/**
 * floors.js — the floor planner: the plan's lines dropped onto floors.
 *
 * Blocks. Each line placed is a block of its machines at their real
 * footprint, in rows. A machine's inputs are on its front edge and its outputs
 * on its back, a port each (fluids too); every input item has its own belt
 * lane in front of each row, every output item its own lane behind. A feeder
 * down the left brings each input to its lanes, a collector down the right
 * takes each output away. Drop a line on a floor, drag it (1 m steps), turn
 * it, set how many machines and how many to a row, move it to another floor;
 * drop it again for the rest.
 *
 * Manifolds. Along each lane a splitter in front of each machine. A splitter
 * shares what arrives evenly among the outputs that can still take items; a
 * machine takes one full stack into its input slot before items pass it by. So
 * the first machines get ½, ¼, … of the belt and fill up, and only then does
 * enough run on to the last: geometry.js simulates it, and says how long until
 * every machine runs at 100%. Set a limit and each block splits itself: the
 * fewest groups, each its own manifold, fed by an exact early split (a
 * balancer of 1→2 and 1→3 splitters; for 5, 7, 10… groups the spare outputs
 * loop back through a merger) that bring every machine to 100% within it. A
 * group per machine always does, so the limit is always met. A lane that
 * takes more than one belt is fed in groups, a belt each. On the way out, mergers
 * share a full belt equally between what's on it and what joins: below a full
 * belt nothing backs up; over, it needs another belt.
 *
 * Routing. What each block takes comes from the blocks that make it (shared by
 * how many machines each holds), else from IN at the ground floor's edge; what
 * no line takes goes to OUT. Belts of the same item share their way where they
 * can — joining at a merger, parting at a splitter — and keep off the others'
 * (a crossing needs a lift or an overpass: counted). Between floors a belt
 * rises in a lift where nothing stands in the way on any floor it passes.
 * A block taking several items can have them come on one sushi belt: sorted at
 * the block by Smart Splitters (an item an output), each lane ending in a Smart Splitter
 * (Overflow → an AWESOME Sink) so one item backing up can't stall the rest.
 *
 * Saved with the factory (SC.floor_layout): undoable, saved by itself, never
 * re-solved for.
 */
import { RESULT, SC, itemName, FLUIDS, MACHINE_SIZE, STACKS, CYCLES, RECIPES, LOGISTICS, PROGRESS, TRANSPORT, BUILT, HEAD_LIFT, mCol, MABBR, setLogistics, setResult, fetchScenario } from './state.js';
import { itemColor, manifoldTree, feedTree, simulateFill, planGroups, groupSizes, balancer, simulateFactory } from './geometry.js';
import { carrier as carrier0, ordered, rname } from './ui.js';

// The belt router compiled to WebAssembly (wasm/route, built by wasm/build.sh): the same search as `astar` below,
// several times faster. If it can't load, the JavaScript one runs
let RW = null;
try {
  const r = await fetch(new URL('./route.wasm', import.meta.url));
  if (r.ok) RW = (await WebAssembly.instantiate(await r.arrayBuffer())).instance.exports;
} catch { RW = null; }
const wasmOn = () => !!RW && !globalThis.__NOWASM;

// what carries an item at a rate: asked thousands of times a draw, so remembered
const CMEMO = new Map();
const carrier = (item, rate) => {
  const k = `${item}|${Math.round(rate * 1000)}|${PROGRESS.belt}|${PROGRESS.pipe}`;
  let v = CMEMO.get(k);
  if (!v) { if (CMEMO.size > 5000) CMEMO.clear(); v = carrier0(item, rate); CMEMO.set(k, v); }
  return v;
};

const FOUND = 8, GAP = 1, BELT = 1, STEP = 1.5, PAD = 0.5, BELT_LAYER = 4;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = v => (Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : +v.toFixed(2)).toLocaleString();
// a block's label, cut to the width it has (about 5.5 px a character)
const fitLabel = (px, t) => { const n = Math.max(4, Math.floor(px / 5.5)); return esc(t.length > n ? t.slice(0, n - 1) + '…' : t); };
const sizesTxt = z => { const c = {}; z.forEach(x => { c[x] = (c[x] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[0] - a[0]).map(([x, k]) => `${k}×${x}`).join(' + '); };
const secs = t => (!isFinite(t) ? 'over 4 h' : t < 90 ? `${Math.round(t)} s` : `${(t / 60).toFixed(t < 600 ? 1 : 0)} min`);

let CUR = 0, SEL = null, K = 6;          // the floor whose size the bar sets, the block picked, px per metre
let FOCUS = null;                         // the item whose belts, pipes and lifts are picked out (a click on one)
let PADX = 34, TOP = 64;                  // the drawing's margins (room for stations outside the floors)
const GAPF = 14;                         // metres between floors side by side
const margins = () => { PADX = 34 + 14 * K; TOP = 50 + 14 * K; };
// where each floor starts in the drawing, in metres from the left
const offsets = () => { let o = 0; return layout().floors.map(f => { const x = o; o += f.w * FOUND + GAPF; return x; }); };
// the floor under a point of the drawing (metres from its left), and where on it
const floorAt = gx => { const O = offsets(), fs = layout().floors; let fi = 0; O.forEach((o, i) => { if (gx >= o - GAPF / 2) fi = i; }); return [fi, gx - O[fi]]; };

// ── The model ──
function layout() {
  if (!SC.floor_layout || !Array.isArray(SC.floor_layout.floors) || !SC.floor_layout.floors.length)
    SC.floor_layout = { floors: [{ w: 12, d: 12 }], blocks: [] };
  SC.floor_layout.blocks = SC.floor_layout.blocks || [];
  return SC.floor_layout;
}
function changed() {
  document.dispatchEvent(new Event('layout-changed'));   // saved by itself, undoable
  draw();
}
const LMEMO = new WeakMap();                 // the plan's lines in build order, once per plan
const lines = () => {
  if (!RESULT) return [];
  // power goes by wire, not belt: not an input or output here
  const noPower = f => (f.outputs?.Power != null || f.inputs?.Power != null
    ? { ...f, outputs: Object.fromEntries(Object.entries(f.outputs || {}).filter(([k]) => k !== 'Power')), inputs: Object.fromEntries(Object.entries(f.inputs || {}).filter(([k]) => k !== 'Power')) } : f);
  if (!LMEMO.has(RESULT)) LMEMO.set(RESULT, ordered((RESULT.flows || []).filter(f => f.machines_final > 0).map(noPower)));
  return LMEMO.get(RESULT);
};
const lineOf = key => lines().find(f => f.recipe_key === key);
// Each machine's clock in a block, against the line's average (1 = average).
const evenable = f => !(f.layout || []).some(g => (g.shards || 0) > 0 || (g.sloops || 0) > 0);
// (a line's clocks sorted once; a block's, once per where it starts in them — the same array each time: not to be changed)
const LCLK = new WeakMap(), ONES = new Map(), SIGS = new WeakMap(), BEFORE = new WeakMap();
const avgClock = f => (f.layout?.length ? f.layout.reduce((a, g) => a + g.count * (+g.clock_pct || 100), 0) / f.layout.reduce((a, g) => a + g.count, 0) : +f.clock_pct || 100);
function clocksOf(b) {
  const f = lineOf(b.line), n = Math.max(1, b.count);
  if (f && b.clock) {                          // a dedicated block: its own clock, every machine alike
    const k = `${n}|${b.clock}|${avgClock(f)}`;
    let o = ONES.get(k);
    if (!o) ONES.set(k, (o = Object.freeze(Array(n).fill(b.clock / avgClock(f)))));
    return o;
  }
  if (!f || evenable(f)) { let o = ONES.get(n); if (!o) ONES.set(n, (o = Object.freeze(Array(n).fill(1)))); return o; }
  let L = LCLK.get(f);
  if (!L) {
    // each machine: its clock, and what its somersloops make of its output (1 + sloops / slots)
    const amp = g => 1 + (+g.sloops || 0) / (f.sloop_slots || 1);
    const ms = (f.layout?.length ? f.layout.flatMap(g => Array(g.count).fill([+g.clock_pct || 100, amp(g)])) : Array(f.machines_final).fill([+f.clock_pct || 100, 1]))
      .sort((x, y) => y[0] - x[0] || y[1] - x[1]);      // the fastest first on the lane or pipe: they fill first
    const all = ms.map(m => m[0]), mk = ms.map(m => m[0] * m[1]);
    LCLK.set(f, (L = { all, mk, mean: all.reduce((a, v) => a + v, 0) / (all.length || 1) || 100, mkMean: mk.reduce((a, v) => a + v, 0) / (mk.length || 1) || 100, by: new Map(), byO: new Map() }));
  }
  // where its machines start in the line's: after the blocks of the line before it (by id), worked out once
  // for the blocks as they stand
  const bl = layout().blocks;
  let sig = BEFORE.get(bl);
  if (!sig || sig.n !== bl.length || sig.counts !== bl.reduce((a, o) => a + o.count * 31 + (o.id || 0), 0)) {
    const at = new Map(), run = {};
    [...bl].sort((x, y) => (x.id || 0) - (y.id || 0)).forEach(o => { at.set(o, run[o.line] || 0); run[o.line] = (run[o.line] || 0) + o.count; });
    BEFORE.set(bl, (sig = { n: bl.length, counts: bl.reduce((a, o) => a + o.count * 31 + (o.id || 0), 0), at }));
  }
  const before = sig.at.get(b) ?? 0;
  const key = `${n}|${before}`;
  let w = L.by.get(key);
  if (!w) {
    w = Object.freeze(Array.from({ length: n }, (_, i) => (L.all[Math.min(L.all.length - 1, before + i)] ?? L.mean) / L.mean));
    L.by.set(key, w);
    L.byO.set(key, Object.freeze(Array.from({ length: n }, (_, i) => (L.mk[Math.min(L.mk.length - 1, before + i)] ?? L.mkMean) / L.mkMean)));
  }
  return w;
}
// what each machine of a block makes against the line's average: its clock, and its somersloops
function outsOf(b) {
  const w = clocksOf(b), L = LCLK.get(lineOf(b.line));
  if (!L || b.clock) return w;
  for (const [k, v] of L.by) if (v === w) return L.byO.get(k);
  return w;
}
const clockSig = b => {
  const f = lineOf(b.line);
  if (b.clock) return `k${b.count}|${b.clock}`;
  if (!f || evenable(f)) return `e${b.count}`;
  const w = clocksOf(b);
  let v = SIGS.get(w);
  if (v == null) SIGS.set(w, (v = w.map(x => x.toFixed(3)).join(',')));
  return v;
};
const SUMS = new WeakMap();
const wsum = b => { const w = clocksOf(b); let v = SUMS.get(w); if (v == null) SUMS.set(w, (v = w.reduce((a, x) => a + x, 0))); return v; };   // the block's machines, in average machines
const placed = key => layout().blocks.filter(b => b.line === key).reduce((a, b) => a + b.count, 0);

// A block's shape, in floor metres as placed: its box, machines, lanes,
// feeders and collectors, the stubs to each port; when its feed is split
// early, per solid input an exact split laid out as a tree along the lane…
const STAGE = 5;                     // a splitter (4 m) and a metre of belt
export function shape(b) {
  const f = lineOf(b.line);
  const [w, l, h] = MACHINE_SIZE[f?.machine] || [8, 8, 8];
  const ins = Object.keys(f?.inputs || {}), outs = Object.keys(f?.outputs || {});
  const n = Math.max(1, b.count);
  const sp = split(b), sizes = sp.sizes, bal = sizes.length > 1 ? sp.bal : null;
  const balIns = bal ? ins : [];
  const BW = bal ? STAGE * (bal.loop ? 2 : 1) : 0;                // the first splitter, and a loop's merger
  const cols = Math.max(1, Math.min(n, b.cols || autoCols(f, n, BW))), rows = Math.ceil(n / cols);
  const left = BW + PAD + ins.length * STEP, right = PAD + outs.length * STEP;
  const front = PAD + ins.length * STEP, back = PAD + outs.length * STEP, rowH = front + l + back;
  const W = left + cols * w + (cols - 1) * GAP + right, D = Math.max(rows * rowH, balIns.length * STAGE);
  // local (unrotated) → floor: a quarter turn clockwise per rot
  const rot = ((b.rot || 0) % 4 + 4) % 4;
  const tf = (x, y) => {
    let p = [x, y];
    for (let i = 0; i < rot; i++) p = [(i % 2 ? W : D) - p[1], p[0]];
    return [b.x + p[0], b.y + p[1]];
  };
  const rect = (x, y, rw, rh) => { const a = tf(x, y), c = tf(x + rw, y + rh); return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.abs(c[0] - a[0]), Math.abs(c[1] - a[1])]; };
  const machines = [], lanes = [], stubs = [], splitters = [], feeds = [], gp = {};
  const starts = sizes.map((_, i) => sizes.slice(0, i).reduce((a, x) => a + x, 0));
  const rowLen = r => { const k = Math.min(cols, n - r * cols); return k * w + (k - 1) * GAP; };
  const colX = j => W - right + PAD + j * STEP;                      // output j's collector
  const fx = j => BW + PAD + j * STEP;                               // input j's feeder
  for (let r = 0; r < rows; r++) {
    const y0 = r * rowH, k = Math.min(cols, n - r * cols);
    ins.forEach((it, j) => lanes.push({ item: it, dir: 'in', r: rect(fx(j), y0 + PAD + j * STEP, left + rowLen(r) - fx(j), BELT) }));
    outs.forEach((it, j) => lanes.push({ item: it, dir: 'out', r: rect(left, y0 + front + l + PAD + j * STEP, colX(j) + BELT - left, BELT) }));
    for (let c = 0; c < k; c++) {
      const i = r * cols + c, mx = left + c * (w + GAP), my = y0 + front;
      machines.push({ i, r: rect(mx, my, w, l), at: tf(mx + w / 2, my + l / 2) });
      ins.forEach((it, j) => {
        const px = mx + w * (j + 1) / (ins.length + 1), ly = y0 + PAD + j * STEP + BELT / 2;
        stubs.push({ item: it, a: tf(px, ly), b: tf(px, my) });
        const g = starts.indexOf(i);
        if (bal && g >= 0 && balIns.includes(it)) (gp[it] = gp[it] || [])[g] = [px, ly];
      });
      outs.forEach((it, j) => {
        const px = mx + w * (j + 1) / (outs.length + 1);
        stubs.push({ item: it, a: tf(px, my + l), b: tf(px, y0 + front + l + PAD + j * STEP + BELT / 2) });
      });
    }
  }
  const bh = balIns.length ? Math.min(STAGE, D / balIns.length) : 0;
  // the split as a tree: m outputs (the k groups, and the loop's spares first, looped back from near
  // the start), parted by the balancer's ways in turn; each splitter where its first group starts
  balIns.forEach((it, j) => {
    const root = [BW - 0.5, (j + 0.5) * bh], at = gp[it] || [], k = sizes.length;
    const leaves = [...Array(bal.loop).fill(-1), ...sizes.map((_, g) => g)];
    const edge = (a, b, share, loop) => {
      const pts = Math.abs(a[1] - b[1]) < 1e-6 ? [a, b] : [a, [a[0], b[1]], b];
      feeds.push({ item: it, share, loop, pts: pts.map(p => tf(p[0], p[1])), m: Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) });
    };
    const grow = (chunk, depth, pos) => {
      if (chunk.length === 1) return;
      splitters.push({ item: it, at: tf(pos[0], pos[1]), ways: bal.ways[depth] });
      const per = chunk.length / bal.ways[depth];
      for (let c = 0; c < bal.ways[depth]; c++) {
        const part = chunk.slice(c * per, (c + 1) * per), real = part.filter(g => g >= 0);
        if (!real.length) { edge(pos, root, part.length / bal.m, true); continue; }       // spare: back to the start
        const to = at[real[0]] || pos;
        if (to[0] !== pos[0] || to[1] !== pos[1]) edge(pos, to, real.length / k, false);
        grow(part, depth + 1, to);
      }
    };
    grow(leaves, 0, root);
  });
  const balancers = balIns.map((it, j) => ({ item: it, r: rect(0.5, j * bh + 0.5, BW - 1, Math.max(1, bh - 1)) }));   // where the split starts
  const feeders = ins.map((it, j) => ({ item: it, r: rect(fx(j), 0, BELT, (rows - 1) * rowH + PAD + j * STEP + BELT) }));
  const collectors = outs.map((it, j) => { const y = front + l + PAD + j * STEP; return { item: it, r: rect(colX(j), y, BELT, D - y) }; });
  const inAt = Object.fromEntries(ins.map((it, j) => [it, balIns.includes(it) ? tf(-0.5, (balIns.indexOf(it) + 0.5) * bh) : tf(fx(j) + BELT / 2, 0)]));
  const outAt = Object.fromEntries(outs.map((it, j) => [it, tf(colX(j) + BELT / 2, D + 0.5)]));
  const box = rect(0, 0, W, D);
  // what it makes and takes itself (a Blender's acid): out of each row's end, teed straight back into its input there
  const loops = outs.filter(it => ins.includes(it)).map(it => ({ item: it, m: loopM(f, it) }));
  return { f, w, l, h, W: box[2], D: box[3], box, machines, lanes, stubs, feeders, collectors, splitters, balancers, feeds, loops,
           cols, rows, sizes, bal, balIns, ins, outs, in: inAt, out: outAt, BW,
           w: clocksOf(b), clock: f ? (f.layout?.length ? f.layout.reduce((a, g) => a + g.count * (+g.clock_pct || 100), 0) / f.layout.reduce((a, g) => a + g.count, 0) : +f.clock_pct || 100) : 100 };
}
// a row's tee from its output pipe back into its input: across the machine and the pipes between
function loopM(f, it) {
  const l = (MACHINE_SIZE[f?.machine] || [8, 8, 8])[1], ins = Object.keys(f?.inputs || {}), outs = Object.keys(f?.outputs || {});
  return l + 2 * PAD + (ins.length + 2 * Math.max(0, outs.indexOf(it))) * STEP + BELT;
}
// How many to a row by itself: as many as fit the floor's width
function autoCols(f, n, bw = 0, across = null) {
  const fl = { w: across ?? (layout().floors[CUR] || { w: 12 }).w };
  const [w] = MACHINE_SIZE[f?.machine] || [8];
  const ins = Object.keys(f?.inputs || {}).length, outs = Object.keys(f?.outputs || {}).length;
  const fit = Math.max(1, Math.min(n, Math.floor((fl.w * FOUND - 6 - bw - 2 * PAD - (ins + outs) * STEP + GAP) / (w + GAP))));   // 3 m each side for belts
  return Math.ceil(n / Math.ceil(n / fit));                         // the rows as even as can be: 5 + 4, not 8 + 1
}

// ── Manifolds ──
// One input lane of a block: each machine's need, the belt's rate, how long it
// takes to reach 100% as the block is split, and as one manifold…
const MEMO = new Map();
const SIM = hold => ({ hold, max: 4 * 3600 });   // long manifolds take an hour or more
const memo = (key, fn) => {
  if (MEMO.has(key)) return MEMO.get(key);
  if (MEMO.size > 600) MEMO.clear();
  const v = fn(); MEMO.set(key, v); return v;
};
// How the block splits its feed: the cheapest split (fewest parts, no faster
// belt for a balancer's loop) that fills every solid input within its budget
// (the factory's limit, or tighter where what feeds it comes up late; none set…
export function split(b, lim = factory().budget.get(b) ?? (layout().fill_limit > 0 ? layout().fill_limit : null)) {
  const f = lineOf(b.line), n = Math.max(1, b.count);
  if (!f) return { k: 1, sizes: [n], t: 0, now: 0, bal: null };
  const N = f.machines_final;
  // every input — a pipe's as a belt's: a manifold that fills from the front
  const ins = Object.keys(f.inputs || {}).filter(it => f.inputs[it] > 0), sol = ins;
  const w = clocksOf(b);
  const solids = sol.map(it => ({ per: f.inputs[it] / N, hold: FLUIDS.has(it) ? 50 : STACKS[it] || 100, needs: w.map(v => f.inputs[it] / N * v) }));
  const ws = wsum(b);
  const min = Math.max(1, ...ins.map(it => carrier(it, f.inputs[it] / N * ws).n || 1));
  // a balancer per lane (or pipe); one whose loop needs a faster belt than the lane costs the most
  const score = (k, bal) => sol.reduce((a, it) => {
    const r = f.inputs[it] / N * ws, base = carrier(it, r), loop = carrier(it, r * bal.m / k);
    return a + (loop.cap > base.cap + 1e-9 || loop.n > base.n ? 1000 : 0) + bal.splitters + bal.mergers;
  }, 0) + k / 2;
  const key = ['split', b.line, n, lim ?? '-', min, PROGRESS.belt, clockSig(b), ...solids.map(x => `${x.per}:${x.hold}`)].join('|');
  return memo(key, () => solids.length ? planGroups(n, solids, lim, min, { max: 4 * 3600, score })
    : { k: Math.min(n, min), sizes: groupSizes(n, min), t: 0, now: 0, bal: min > 1 ? balancer(min) : null });
}
export function manifold(b, item) {
  const f = lineOf(b.line);
  if (!f || !(f.inputs?.[item] > 0)) return null;
  const per = f.inputs[item] / f.machines_final, n = b.count, rate = per * wsum(b), cr = carrier(item, rate);
  const fluid = FLUIDS.has(item), hold = fluid ? 50 : STACKS[item] || 100, sp = split(b), sizes = sp.sizes;
  return memo([item, per, n, sizes.join(','), hold, clockSig(b)].join('|'), () => {
    const needs = clocksOf(b).map(v => per * v);
    const now = simulateFill(feedTree(needs, sizes), rate, SIM(hold));
    let one;   // as one manifold: only the inspector asks, so worked out when it does
    return { item, per, n, rate, cr, hold, fluid, now, sizes, bal: sp.bal,
             get one() { return one ??= sizes.length === 1 ? now : simulateFill(manifoldTree(needs), rate, SIM(hold)); } };
  });
}

// ── Routing ──
// Every way an item has to go, and how much: from the block making it to the
// block taking it, or from IN / to OUT (no positions yet)…
function links() {
  const L = layout(), blocks = L.blocks.filter(b => lineOf(b.line)), out = [];
  const byLine = {};
  blocks.forEach(b => (byLine[b.line] = byLine[b.line] || []).push(b));
  const share = bs => { const t = bs.reduce((a, b) => a + wsum(b), 0) || 1; return bs.map(b => [b, wsum(b) / t]); };   // by what each block's machines run at
  const flows = lines(), made = {}, used = {};
  flows.forEach(f => Object.entries(f.outputs || {}).forEach(([it, r]) => (made[it] = made[it] || []).push([f, r])));
  flows.forEach(f => Object.entries(f.inputs || {}).forEach(([it, r]) => { used[it] = (used[it] || 0) + r; }));
  const keyOf = (c, it) => (c.sushi && !FLUIDS.has(it) ? `sushi:${c.id}` : it);
  flows.forEach(f => {
    const takers = share(byLine[f.recipe_key] || []);
    Object.entries(f.inputs || {}).forEach(([it, rate]) => {
      if (!takers.length) return;
      const makers = made[it] || [], madeTot = makers.reduce((a, [, r]) => a + r, 0);
      const fromMakers = Math.min(rate, madeTot * (rate / Math.max(used[it] || rate, 1e-9)));
      takers.forEach(([c, sc]) => {
        let inside = 0;
        makers.forEach(([g, r]) => {
          // a block dedicated to a line feeds only it; a line with blocks dedicated to it takes only from them
          const mb = byLine[g.recipe_key] || [], mine = mb.filter(p => p.ded?.[it] === f.recipe_key || (c.tag && [].concat(p.ded?.[it] ?? []).includes(c.tag)));
          share(mine.length ? mine : mb.filter(p => !p.ded?.[it])).forEach(([p, sp]) => {
            const v = fromMakers * (r / (madeTot || 1)) * sc * sp;
            if (v > 1e-6) { inside += v; out.push({ item: it, key: keyOf(c, it), rate: v, from: p, to: c, fl: [p.floor, c.floor] }); }
          });
        });
        const outside = rate * sc - inside;           // not made here, or by a line not placed: from IN
        if (outside > 1e-6) out.push({ item: it, key: keyOf(c, it), rate: outside, from: 'IN', to: c, fl: [null, c.floor] });
      });
    });
    Object.entries(f.outputs || {}).forEach(([it, rate]) => {       // what no line here takes: OUT
      const tot = (made[it] || []).reduce((a, [, r]) => a + r, 0);
      const left = rate - Math.min(rate, (used[it] || 0) * rate / Math.max(tot, 1e-9));
      if (left > 1e-6) takers.forEach(([p, sp]) => out.push({ item: it, key: it, rate: left * sp, from: p, to: 'OUT', fl: [p.floor, null] }));
    });
  });
  // what comes in or goes out: at its dock
  const D = docks(out);
  out.forEach(n => {
    if (n.from === 'IN') { n.dock = D.in[n.item]; n.fl[0] = n.dock.floor; }
    if (n.to === 'OUT') { n.dock = D.out[n.item]; n.fl[1] = n.dock.floor; }
  });
  return out;
}

// What stands at a dock: a belt (or pipe) from outside, a truck station, or a train station with its
// freight platforms. Yours if you've picked (click the dock), else how the Blackboard's route brings it.
let BOARD = null;                             // the Blackboard: its routes (mode, trip time) and vehicles
function routeOf(d) {
  if (!BOARD || !BUILT.key) return null;
  const me = BUILT.key, srcs = d.side === 'in' ? (SC.from_factories || []).filter(x => x.item === d.item).map(x => x.factory) : [];
  const rs = BOARD.layout?.routes || [];
  for (const src of srcs) {
    const r = rs.find(r => { const st = r.stops || [r.a, r.b]; return st.includes(me) && st.includes(src); });
    if (r) return { mode: r.mode || 'train', trip: +r.trip_min || 1, src };
  }
  return null;
}
function station(d) {
  const L = layout(), fluid = FLUIDS.has(d.item), rt = routeOf(d);
  const auto = rt ? (rt.mode === 'train' ? 'train' : rt.mode === 'truck' || rt.mode === 'tractor' ? 'truck' : 'belt') : 'belt';
  let kind = L.docks?.[`${d.side}:${d.item}`] || auto;
  if (fluid && kind === 'truck') kind = 'belt';          // a truck carries no fluid (unpackaged)
  const best = TRANSPORT.belts?.[PROGRESS.belt] || 780, stack = STACKS[d.item] || 100;
  const P = LOGISTICS.parts || {}, out = { kind, auto: kind === auto, route: rt, parts: {}, blocks: [], label: '' };
  if (kind === 'train') {
    const plat = Math.max(1, Math.ceil(d.rate / (fluid ? 1200 : 2 * best) - 1e-9)), pn = fluid ? 'Fluid_Freight_Platform' : 'Freight_Platform';
    out.parts = { Train_Station: 1, [pn]: plat };
    out.blocks = [P.Train_Station?.size_m || [16, 10], ...Array(plat).fill(P[pn]?.size_m || [16, 10])];
    const v = BOARD?.vehicles?.train;
    const cars = rt && v ? Math.ceil(d.rate * rt.trip / (fluid ? v.fluid : v.stacks * stack) - 1e-9) : null;
    out.label = `a train station, ${plat} ${fluid ? 'fluid ' : ''}freight platform${plat > 1 ? 's' : ''}${cars ? ` — about ${cars} freight car${cars > 1 ? 's' : ''} on the route from ${esc(rt.src)}` : ''}`;
  } else if (kind === 'truck') {
    const per = Math.min((P.Truck_Station?.stacks_per_min || 120) * stack, 2 * best), n = Math.max(1, Math.ceil(d.rate / per - 1e-9));
    out.parts = { Truck_Station: n };
    out.blocks = Array(n).fill(P.Truck_Station?.size_m || [16, 12]);
    const v = BOARD?.vehicles?.truck;
    const trucks = rt && v ? Math.ceil(d.rate * rt.trip / (v.stacks * stack) - 1e-9) : null;
    out.label = `${n} truck station${n > 1 ? 's' : ''}${trucks ? ` — about ${trucks} truck${trucks > 1 ? 's' : ''} on the route from ${esc(rt.src)}` : ''}`;
  } else out.label = fluid ? 'a pipe from outside' : 'a belt from outside';
  return out;
}

// Docks: each item that comes in, and each that goes out, has its own on the edge of a floor that
// opens to the outside (floor 1, unless you say others do) — where a train or truck station, or the
// belt from one, meets the factory.
const outsideFloors = L => { const o = L.floors.map((f, i) => (f.outside ? i : -1)).filter(i => i >= 0); return o.length ? o : [0]; };
function docks(ls) {
  const L = layout(), fl = outsideFloors(L), want = { in: {}, out: {} };
  ls.forEach(n => {
    const side = n.from === 'IN' ? 'in' : n.to === 'OUT' ? 'out' : null;
    if (!side) return;
    const b = side === 'in' ? n.to : n.from;
    (want[side][n.item] = want[side][n.item] || []).push({ b, r: n.rate });
  });
  const placed = [], out = { in: {}, out: {} };
  ['in', 'out'].forEach(side => Object.entries(want[side]).sort((a, b) => a[0].localeCompare(b[0])).forEach(([it, us]) => {
    const tot = us.reduce((a, u) => a + u.r, 0) || 1;
    const floor = fl.reduce((best, f) => { const c = us.reduce((a, u) => a + u.r * Math.abs(u.b.floor - f), 0); return c < best[1] - 1e-9 ? [f, c] : best; }, [fl[0], Infinity])[0];
    const W = L.floors[floor].w * FOUND, Dp = L.floors[floor].d * FOUND;
    const here = us.filter(u => u.b.floor === floor), use = here.length ? here : us;
    const ut = use.reduce((a, u) => a + u.r, 0) || 1;
    const cx = use.reduce((a, u) => a + u.r * (u.b.x + 8), 0) / ut, cy = use.reduce((a, u) => a + u.r * (u.b.y + 8), 0) / ut;
    // the nearest edge; outputs prefer the far side from inputs when it's a tie
    const edges = [['l', cx], ['r', W - cx], ['t', cy], ['b', Dp - cy]].sort((a, b) => a[1] - b[1] || (side === 'out' ? (b[0] === 'r') - (a[0] === 'r') : 0));
    const e = edges[0][0];
    let along = e === 'l' || e === 'r' ? cy : cx;
    const len = e === 'l' || e === 'r' ? Dp : W;
    along = Math.max(3, Math.min(len - 3, along));
    // a few metres from any dock already on that edge
    for (let k = 0; k < 40 && placed.some(p => p.floor === floor && p.e === e && Math.abs(p.along - along) < 6); k++) along = Math.min(len - 3, along + 6);
    const at = e === 'l' ? [0, along] : e === 'r' ? [W, along] : e === 't' ? [along, 0] : [along, Dp];
    const d = { item: it, side, floor, e, along, at, rate: tot };
    placed.push(d); out[side][it] = d;
  }));
  return out;
}
// The same, placed: from the maker's collector to the taker's feeder (a sushi
// block: its solid inputs into its first feeder)
function legs() {
  const L = layout(), sh = new Map(L.blocks.filter(b => lineOf(b.line)).map(b => [b, shape(b)]));
  const into = (c, it) => (c.sushi && !FLUIDS.has(it) ? sh.get(c).in[sh.get(c).ins.find(x => !FLUIDS.has(x))] : sh.get(c).in[it]);
  const out = links().map(n => ({ ...n, a: n.from === 'IN' ? n.dock.at : sh.get(n.from).out[n.item], b: n.to === 'OUT' ? n.dock.at : into(n.to, n.item) }));
  return { legs: out, sh };
}

// ── Coming up from empty ──
// The whole factory starts empty: each block fills only as fast as the blocks
// feeding it come up.
const FMEMO = new WeakMap();
// how long each way is, in metres, as last routed: from (block id or IN) | to (block id or OUT) | item
const DIST = new Map();
const viaKey = pt => `${legKey(pt)}|${pt.floor}`;                 // a way's part on one floor
const legKey = n => `${n.from === 'IN' ? 'IN' : n.from.id}|${n.to === 'OUT' ? 'OUT' : n.to.id}|${n.item}`;
// not routed yet: from where the blocks stand, and a floor's height for each floor up or down
const guess = n => {
  const at = x => (x === 'IN' || x === 'OUT' ? [...n.dock.at, n.dock.floor] : [x.x, x.y, x.floor]);
  const a = at(n.from), b = at(n.to);
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) * 15 + 10;
};
let FROZEN = null;                           // while Tidy tries layouts, or a block is dragged: the splits as they were
let DRAG = false;
// a block's first batch: what it makes comes out a batch's time after it starts (its fastest machine's)
const lagOf = b => {
  const f = lineOf(b.line), c = CYCLES[b.line] ?? CYCLES[f?.recipe_key] ?? 0;
  if (!c) return 0;
  // its fastest machine's clock (power shards): at 250% a craft takes 2/5 the time; somersloops don't change it
  const top = Math.max(...clocksOf(b)) * avgClock(f) || 100;
  return c * 100 / top;
};
// fixed: the splits held (Tidy trying layouts) — the start-up of the blocks where they now stand, on them
function factory(fixed = null, fixedPrime = null) {
  if (FROZEN && !fixed) return FROZEN;
  const L = layout(), bs = L.blocks.filter(b => lineOf(b.line)), lim = L.fill_limit > 0 ? L.fill_limit : null;
  if (!RESULT || !bs.length) return { t: 0, done: new Map(), budget: new Map(), fastest: false, seeds: [], prio: [], over: [], dist: [], limits: new Map(), primed: new Map(), loads: [] };
  let key = [lim, fixed ? 'fixed' : '', ...bs.map(b => `${b.id}:${b.line}:${b.count}:${b.sushi ? 1 : 0}:${b.floor}:${clockSig(b)}`)].join('|');
  const per = FMEMO.get(RESULT) || new Map();
  FMEMO.set(RESULT, per);
  const idx = new Map(bs.map((b, i) => [b, i])), made = (b, it) => { const f = lineOf(b.line); return (f.outputs[it] || 0) / f.machines_final * wsum(b); };
  // each way: its share of what its maker makes, how much its belts carry, how long items take down it
  // (its routed length over the belt's speed — before it's routed, from where the blocks stand)
  const feeds = links().map(n => {
    const cr = carrier(n.item, n.rate);
    return { to: n.to === 'OUT' ? -1 : idx.get(n.to), item: n.item, from: n.from === 'IN' ? -1 : idx.get(n.from), rate: n.rate,
             share: n.from === 'IN' ? 0 : n.rate / (made(n.from, n.item) || 1), cap: (cr.cap || Infinity) * (cr.n || 1), delay: travel(n, cr),
             lag: n.from === 'IN' ? 0 : lagOf(n.from) };
  });
  // a dedicated line (all it makes of this goes here) merged with a shared one — an overflow, an import:
  // a priority merger, the dedicated line first, so it's used up and never held back
  const prio = [], over = [], ls0 = links();
  const ded = f => f.from >= 0 && feeds.filter(g => g.from === f.from && g.item === f.item && g.to >= 0).length === 1;
  bs.forEach((b, i) => Object.keys(lineOf(b.line).inputs || {}).forEach(it => {
    const fs = feeds.filter(f => f.to === i && f.item === it && f.from !== i);
    if (FLUIDS.has(it) || fs.length < 2 || !fs.some(ded) || fs.every(ded)) return;
    fs.forEach(f => { if (ded(f)) f.priority = true; });
    const nm = f => (f.from < 0 ? 'what comes in' : rname(lineOf(bs[f.from].line)));
    prio.push({ b, item: it, first: fs.filter(f => f.priority).map(nm).join(' and '), rest: fs.filter(f => !f.priority).map(nm).join(' and ') });
  }));
  // a block's output to several blocks here: to blocks taking alike, a load balancer (an even split, exact);
  // else a chain of Smart Splitters, each block taking all it can and its overflow going on — the block
  // with the longest way downstream first. Split evenly instead, the one taking more would wait on the
  // other's stacks filling from a trickle
  const dist = [];
  bs.forEach((b, i) => Object.keys(lineOf(b.line).outputs || {}).forEach(it => {
    const fs = feeds.filter(f => f.from === i && f.item === it && f.to >= 0 && f.to !== i);
    if (fs.length < 2) return;
    const tot = fs.reduce((a, f) => a + f.rate, 0);
    // a pipe: a valve on each branch but the biggest, set to its share — it takes that and no more, the
    // biggest the rest: exact
    if (FLUIDS.has(it)) {
      const big = fs.reduce((m, f) => (f.rate > m.rate ? f : m), fs[0]);
      fs.forEach(f => { if (f !== big) f.cap = f.rate; });
      dist.push({ b, item: it, kind: 'valve', to: fs.map(f => bs[f.to]), valves: fs.map(f => (f === big ? null : f.rate)) });
      return;
    }
    // a belt's own limit does the splitting: a branch taking exactly what a lower tier carries goes on that
    // tier (it takes no more), the rest split evenly — exact when those taking the rest take alike
    if (!FLUIDS.has(it)) {
      const tiers = Object.entries(TRANSPORT.belts || {}), top = carrier(it, 1).cap;
      const capOf = f => tiers.find(([, c]) => c < top - 1e-9 && Math.abs(c - f.rate) < 1e-6)?.[0];
      const capped = fs.filter(capOf), rest = fs.filter(f => !capOf(f));
      if (capped.length && rest.length && rest.every(f => Math.abs(f.rate - rest[0].rate) < 1e-6)) {
        // an even split, the capped ones held to their belts: each gets its own?
        let left = tot, open = [...fs];
        const got = new Map();
        while (open.length) {
          const per = left / open.length, full = open.filter(f => capOf(f) && f.rate <= per + 1e-9);
          if (!full.length) { open.forEach(f => got.set(f, per)); break; }
          full.forEach(f => { got.set(f, f.rate); left -= f.rate; });
          open = open.filter(f => !full.includes(f));
        }
        if (fs.every(f => Math.abs(got.get(f) - f.rate) < 1e-6)) {
          capped.forEach(f => { const t = capOf(f); f.tier = t; f.cap = TRANSPORT.belts[t]; f.delay = travel(ls0[feeds.indexOf(f)], { tier: t, cap: f.cap, fluid: false }); });
          dist.push({ b, item: it, kind: 'limit', to: fs.map(f => bs[f.to]), tiers: fs.map(f => f.tier || null), legs: capped.map(f => [legKey(ls0[feeds.indexOf(f)]), f.tier]) });
          return;
        }
      }
    }
    // shares in whole outputs of a balancer of k (up to 48): a ratio balancer — each exactly its share
    let k = 0;
    for (let m = fs.length; m <= 48 && !k; m++) if (fs.every(f => { const v = f.rate / tot * m; return v >= 1 - 1e-9 && Math.abs(v - Math.round(v)) < 1e-6 * m; })) k = m;
    if (k) {
      fs.forEach(f => { f.weight = Math.round(f.rate / tot * k); });
      dist.push({ b, item: it, kind: 'balance', k, to: fs.map(f => bs[f.to]), n: fs.map(f => f.weight) });
      return;
    }
    // the chain: the one that fills soonest first (its stacks over what's left over while it fills) — it takes
    // it all till full, then passes everything on
    const fillT = f => (bs[f.to].count * (STACKS[it] || 100) + f.rate / 60 * f.delay) / Math.max(1e-9, tot - f.rate);
    [...fs].sort((x, y) => fillT(x) - fillT(y)).forEach((f, r) => { f.rank = r; });
    dist.push({ b, item: it, kind: 'chain', to: [...fs].sort((x, y) => x.rank - y.rank).map(f => bs[f.to]) });
  }));
  // a block's output going to blocks here and out of the factory: out gets only the overflow (a Smart Splitter)
  bs.forEach((b, i) => Object.keys(lineOf(b.line).outputs || {}).forEach(it => {
    const fs = feeds.filter(f => f.from === i && f.item === it);
    if (!FLUIDS.has(it) && fs.some(f => f.to >= 0) && fs.some(f => f.to < 0)) over.push({ b, item: it });
  }));
  key += '|' + feeds.map(f => f.delay + f.lag).join(',') + '|' + [...(fixedPrime || [])].join(';');
  if (per.has(key)) return per.get(key);
  const nWays = feeds.length;
  const prefill = new Set();                  // what a block's machines start with a stack of: a loop's
  const primed = new Map(fixedPrime || []);   // a slow line loaded by hand: crafts' worth a machine, by block index
  const reqOf = (f, it) => (RECIPES[f.recipe_key]?.inputs?.[it] || 0) * (CYCLES[f.recipe_key] || 0) / 60;   // what one craft takes: rate × its time
  const spec = (b, lim) => {
    const f = lineOf(b.line), N = f.machines_final, sizes = split(b, lim).sizes, i = idx.get(b);
    return { n: b.count, w: clocksOf(b), wo: outsOf(b), outs: Object.fromEntries(Object.entries(f.outputs || {}).map(([it, r]) => [it, r / N])),
             outHold: Object.fromEntries(Object.keys(f.outputs || {}).map(it => [it, FLUIDS.has(it) ? 50 : STACKS[it] || 100])),
             ins: Object.entries(f.inputs || {}).filter(([, r]) => r > 0).map(([it, r]) => ({ item: it, per: r / N, hold: FLUIDS.has(it) ? 50 : STACKS[it] || 100, fluid: FLUIDS.has(it), sizes, full: prefill.has(`${i}|${it}`),
               req: reqOf(f, it), prime: (primed.get(i) || 0) * reqOf(f, it) })) };
  };
  const budget = new Map(bs.map(b => [b, fixed ? fixed.get(b) ?? lim : lim]));
  let res = null;
  let never = false;                          // not even on its finest splits: no split or belt makes it
  const sim = max => simulateFactory(bs.map(b => spec(b, budget.get(b))), feeds, { max });
  // a loop with nothing coming in from outside (canisters round packagers): from empty nothing would ever
  // go round it. It starts primed — each machine on it with a stack of what goes round, its belts carrying
  // — and the guide says how many that is
  const down = bs.map((_, i) => feeds.filter(f => f.from === i && f.to >= 0).map(f => f.to));
  const reaches = (a, b) => {
    const seen = new Set(), st = [a];
    while (st.length) for (const y of down[st.pop()]) { if (y === b) return true; if (!seen.has(y)) { seen.add(y); st.push(y); } }
    return false;
  };
  const seeds = [], ringed = new Set();
  bs.forEach((b, i) => Object.keys(lineOf(b.line).inputs || {}).forEach(it => {
    const fs = feeds.filter(f => f.to === i && f.item === it);
    if (ringed.has(i) || !fs.length || !fs.every(f => f.from >= 0 && reaches(i, f.from))) return;
    const ring = bs.map((_, j) => j).filter(j => j === i || (reaches(i, j) && reaches(j, i)));
    ring.forEach(j => ringed.add(j));
    const ringF = feeds.filter(f => f.from >= 0 && ring.includes(f.from) && ring.includes(f.to));
    ringF.forEach(f => prefill.add(`${f.to}|${f.item}`));
    // named by what its makers give back besides what they're for (the canister, not the fuel)
    const back = ringF.find(f => Object.keys(lineOf(bs[f.from].line).outputs)[0] !== f.item) || ringF[0];
    seeds.push({ b: bs[back.to], item: back.item, n: Math.ceil(ringF.reduce((a, f) => a + bs[f.to].count * (FLUIDS.has(f.item) ? 50 : STACKS[f.item] || 100) + f.rate / 60 * f.delay, 0)) });
  }));
  // a late block, and what holds it up: the block feeding it whose items come last, and so on up
  const ups = bs.map((_, i) => feeds.filter(f => f.to === i && f.from >= 0 && f.from !== i));
  // late: the slowest way on finer splits, step by step (first: does it ever come up, on its finest?)
  const tighten = first => { for (let it = 0; it < (fixed ? 0 : 24); it++) {
    res = sim(lim == null ? 4 * 3600 : lim + 1);
    if (lim == null || res.t <= lim) break;
    // late: on its finest splits, does it ever come up? If not, no split or belt makes it — it's said so
    if (it === 0 && first) {
      bs.forEach(b => budget.set(b, 0));
      if (!isFinite(sim(4 * 3600).t)) { bs.forEach(b => budget.set(b, lim)); res = sim(4 * 3600); never = true; break; }
      bs.forEach(b => budget.set(b, lim));
    }
    const late = new Set(), up = i => {
      if (late.has(i)) return;
      late.add(i);
      const f = ups[i].reduce((m, f) => (!m || (res.done[f.from] || 0) + f.delay + f.lag > (res.done[m.from] || 0) + m.delay + m.lag ? f : m), null);
      if (f && res.done[f.from] > 0) up(f.from);
    };
    bs.forEach((_, i) => { if (res.done[i] > lim) up(i); });
    let moved = false;
    late.forEach(i => {
      const b = bs[i], cur = budget.get(b), own = split(b, cur).t, next = Math.max(0, Math.min(cur, isFinite(own) ? own : cur) * 0.5 - 1);
      if (next < cur - 1e-9) { budget.set(b, next < 2 ? 0 : next); moved = true; }
    });
    if (!moved) break;
  } };
  tighten(true);
  // no limit, and some never come up (a long manifold on a loop that only just carries enough): those and
  // what holds them up on finer splits, step by step, till every one does — the fewest splitters that make it
  const stuck = lim == null && !fixed && res && !isFinite(res.t);
  if (stuck) {
    for (let k = 0; k < 24 && !isFinite(res.t); k++) {
      const late = new Set(), up = i => {
        if (late.has(i)) return;
        late.add(i);
        ups[i].forEach(f => { if (!(res.done[f.from] > 0) || !isFinite(res.done[f.from])) up(f.from); });
        const f = ups[i].reduce((m, f) => (!m || (res.done[f.from] || 0) + f.delay + f.lag > (res.done[m.from] || 0) + m.delay + m.lag ? f : m), null);
        if (f) up(f.from);
      };
      bs.forEach((_, i) => { if (!isFinite(res.done[i])) up(i); });
      let moved = false;
      late.forEach(i => {
        const b = bs[i], cur = budget.get(b), own = split(b, cur).t, next = cur == null ? (isFinite(own) ? own * 0.5 - 1 : 600) : Math.max(0, Math.min(cur, isFinite(own) ? own : cur) * 0.5 - 1);
        if (cur == null || next < cur - 1e-9) { budget.set(b, next < 2 ? 0 : next); moved = true; }
      });
      if (!moved) break;
      res = sim(4 * 3600);
    }
    if (!isFinite(res.t)) never = true;
  }
  // and once it does (barely, on a loop like that): the slowest way on finer splits while each step still cuts
  // the start-up by a fifth or more — past that, more splitters buy little
  if (stuck && isFinite(res.t)) {
    for (let k = 0; k < 24; k++) {
      const goal = res.t * 0.5, late = new Set(), was = new Map(budget), up = i => {
        if (late.has(i)) return;
        late.add(i);
        const f = ups[i].reduce((m, f) => (!m || (res.done[f.from] || 0) + f.delay + f.lag > (res.done[m.from] || 0) + m.delay + m.lag ? f : m), null);
        if (f && res.done[f.from] > 0) up(f.from);
      };
      bs.forEach((_, i) => { if (res.done[i] > goal) up(i); });
      let moved = false;
      late.forEach(i => {
        const b = bs[i], cur = budget.get(b), own = split(b, cur).t, top = cur == null ? own : Math.min(cur, own);
        const next = isFinite(top) ? Math.max(0, top * 0.5 - 1) : goal;
        if (cur == null || next < cur - 1e-9) { budget.set(b, next < 2 ? 0 : next); moved = true; }
      });
      if (!moved) break;
      const r2 = sim(4 * 3600);
      if (!(r2.t < res.t * 0.8)) { was.forEach((v, b) => budget.set(b, v)); break; }
      res = r2;
    }
  }
  // still late on its finest splits (or, with no limit, slow): the line that comes up last loaded by hand — a
  // craft's worth in each machine, then twice that, and so on to a stack — or else the one holding it up,
  // kept while each step brings the start-up on 5 s or more
  if (!fixedPrime && !isFinite(res?.t) && !never && lim != null) res = sim(4 * 3600);   // (it was run only to the limit, or not at all)
  const primeAll = () => {
    let any = false;
    if (fixedPrime || !res || !isFinite(res.t) || (lim != null && res.t <= lim)) return false;
    // (solids only: a fluid can't be loaded by hand, so a line taking one isn't)
    const most = i => { const f = lineOf(bs[i].line); if (Object.keys(f.inputs || {}).some(it => FLUIDS.has(it))) return 0; return Math.min(...Object.keys(f.inputs || {}).filter(it => reqOf(f, it) > 0).map(it => Math.floor((FLUIDS.has(it) ? 50 : STACKS[it] || 100) / reqOf(f, it)))); };
    for (let k = 0; k < 24 && (lim == null || res.t > lim); k++) {
      let i = res.done.reduce((m, d, j) => (d > res.done[m] ? j : m), 0), ok = false;
      for (let hop = 0; hop < 6 && i != null && !ok; hop++) {
        const c = primed.get(i) || 0, top = most(i);
        // one craft may run out before its supply comes: then two, four… before looking further up
        for (let n = c ? c * 2 : 1; isFinite(top) && n <= top && !ok; n = n * 2 > top && n < top ? top : n * 2) {
          primed.set(i, n);
          const r2 = sim(4 * 3600);
          // kept if it brings the start-up on 5 s, or its own line 5 s with nothing later (two lines neck and neck)
          if (r2.t < res.t - 5 || (r2.done[i] < res.done[i] - 5 && r2.t <= res.t + 1e-6)) { res = r2; ok = true; any = true; }
        }
        if (!ok) { if (c) primed.set(i, c); else primed.delete(i); }
        if (!ok) { const f = ups[i].reduce((m, f) => (!m || (res.done[f.from] || 0) + f.delay + f.lag > (res.done[m.from] || 0) + m.delay + m.lag ? f : m), null); i = f?.from; }
      }
      if (!ok) break;
    }
    // and what turned out not to matter, unloaded
    for (const [i, c] of [...primed]) {
      primed.delete(i);
      const r2 = sim(4 * 3600);
      if (r2.t <= res.t + 1) res = r2; else primed.set(i, c);
    }
    return any;
  };
  // loaded by hand, then (another way now the slowest) finer splits on that, then loads again, while it helps
  for (let pass = 0; pass < 4; pass++) {
    if (!primeAll() || fixed || lim == null || res.t <= lim) break;
    const was = res.t;
    tighten(false);
    res = sim(4 * 3600);
    if (!(res.t < was - 1)) break;
  }
  // what's loaded by hand, item by item
  const loads = [...primed].map(([i, c]) => { const b = bs[i], f = lineOf(b.line); return { b, crafts: c, items: Object.fromEntries(Object.keys(f.inputs || {}).filter(it => reqOf(f, it) > 0).map(it => [it, Math.ceil(c * reqOf(f, it) * b.count)])) }; });
  const specs = () => bs.map(b => spec(b, budget.get(b)));
  if (!res || !isFinite(res.t)) res = simulateFactory(specs(), feeds, { max: 4 * 3600 });
  const out = { t: res.t, done: new Map(bs.map((b, i) => [b, res.done[i]])), budget, fastest: lim != null && isFinite(res.t) && res.t > lim, seeds, prio, over, dist, primed, loads,
                limits: new Map(dist.flatMap(x => x.legs || [])) };
  if (per.size > 50) per.clear();
  per.set(key, out);
  return out;
}

// What a floor's cells cost to cross: machines can't be; lanes, feeders and collectors can, dearly
const GRIDS = new Map();
const GPLAN = new WeakMap();                  // within one plan (its shapes): each floor's, once
function grid(L, sh, floor) {
  let pc = GPLAN.get(sh);
  if (!pc) GPLAN.set(sh, (pc = new Map()));
  if (!pc.has(floor)) pc.set(floor, grid0(L, sh, floor));
  return pc.get(floor);
}
function grid0(L, sh, floor) {
  const fl = L.floors[floor], W = Math.max(1, Math.ceil(fl.w * FOUND)), D = Math.max(1, Math.ceil(fl.d * FOUND));
  const key = `${floor}|${W}|${D}|${[...sh].filter(([b]) => b.floor === floor).map(([b, s]) => `${b.id}:${b.x},${b.y},${b.rot},${b.count},${b.cols},${s.sizes.length}`).join(';')}`;
  if (GRIDS.has(key)) return GRIDS.get(key);
  const c = new Float32Array(W * D).fill(1);
  const mark = (r, v) => {
    for (let y = Math.max(0, Math.floor(r[1])); y < Math.min(D, Math.ceil(r[1] + r[3])); y++)
      for (let x = Math.max(0, Math.floor(r[0])); x < Math.min(W, Math.ceil(r[0] + r[2])); x++) c[y * W + x] = Math.max(c[y * W + x], v);
  };
  sh.forEach((s, b) => {
    if (b.floor !== floor) return;
    [...s.lanes, ...s.feeders, ...s.collectors].forEach(l => mark(l.r, 5));
    s.machines.forEach(m => mark(m.r, Infinity));
    s.balancers.forEach(x => mark(x.r, Infinity));
  });
  if (GRIDS.size > 60) GRIDS.clear();
  const g = { W, D, c };
  GRIDS.set(key, g);
  return g;
}

// A* on the 1 m grid: four ways, a turn costs a little more; a cell another
// belt of the same item already runs on is cheap (they share it), one another
// item runs on dear (a crossing).
// Scratch for A*, kept between calls: costs and where each state came from (valid for this search's
// stamp only, so nothing is cleared), and a binary heap in typed arrays
const AS = { n: 0, best: null, from: null, stamp: null, gen: 0, hk: new Float64Array(1024), hv: new Int32Array(1024), len: 0 };
function asReset(n) {
  if (AS.n < n) Object.assign(AS, { n, best: new Float32Array(n), from: new Int32Array(n), stamp: new Uint32Array(n), gen: 0 });
  if (++AS.gen > 4e9) { AS.stamp.fill(0); AS.gen = 1; }
  AS.len = 0;
}
function hpush(k, v) {
  if (AS.len === AS.hk.length) { const k2 = new Float64Array(AS.len * 2), v2 = new Int32Array(AS.len * 2); k2.set(AS.hk); v2.set(AS.hv); AS.hk = k2; AS.hv = v2; }
  const K = AS.hk, V = AS.hv;
  let i = AS.len++;
  while (i) { const q = (i - 1) >> 1; if (K[q] <= k) break; K[i] = K[q]; V[i] = V[q]; i = q; }
  K[i] = k; V[i] = v;
}
function hpop() {
  const K = AS.hk, V = AS.hv, top = V[0], k = K[--AS.len], v = V[AS.len], n = AS.len;
  let i = 0;
  for (;;) { const l = 2 * i + 1; if (l >= n) break; const m = l + 1 < n && K[l + 1] < K[l] ? l + 1 : l; if (K[m] >= k) break; K[i] = K[m]; V[i] = V[m]; i = m; }
  K[i] = k; V[i] = v;
  return top;
}
// F: the floor's belts so far — how many items run on each cell (occ), and each item's cells (keys)
let MINE = new Uint8Array(0);
const GS = { of: new WeakMap(), at: [], next: 0 };      // floor grids held in the router's memory, a slot each
function astar(g, a, b, F, key, cross = 4) {
  const { W, D } = g, n = W * D;
  const cell = p => [Math.min(W - 1, Math.max(0, Math.floor(p[0]))), Math.min(D - 1, Math.max(0, Math.floor(p[1])))];
  const [sx, sy] = cell(a), [tx, ty] = cell(b), ks = F.keys.get(key);
  // the distance left, weighed: a cell on the item's own belts costs as little as 0.35; with none of them down
  // yet, every cell costs 1 at least — the same shortest way, found several times sooner
  const hw = ks && ks.size ? 0.35 : 1;
  if (!wasmOn()) {
    if (MINE.length < n) MINE = new Uint8Array(n);
    if (ks) for (const c of ks) MINE[c] = 1;
    try { return astarJS(g, sx, sy, tx, ty, F.occ, MINE, cross, hw); } finally { if (ks) for (const c of ks) MINE[c] = 0; }
  }
  let gs = GS.of.get(g);
  if (gs == null || GS.at[gs] !== g) {
    gs = GS.next; GS.next = (GS.next + 1) % 24; GS.at[gs] = g; GS.of.set(g, gs);
    const p = RW.grid_ptr(gs, n);
    new Float32Array(RW.memory.buffer, p, n).set(g.c);
  }
  const mp = RW.mine_ptr(n);
  if (ks) { const m = new Uint8Array(RW.memory.buffer, mp, n); for (const c of ks) m[c] = 1; }
  const len = RW.astar(gs, F.fi, W, D, sx, sy, tx, ty, cross, 400000, hw);
  if (ks) { const m = new Uint8Array(RW.memory.buffer, mp, n); for (const c of ks) m[c] = 0; }
  return len < 0 ? null : Array.from(new Int32Array(RW.memory.buffer, RW.path_ptr(), len));
}
function astarJS(g, sx, sy, tx, ty, occ, mine, cross, hw) {
  const { W, D, c } = g;
  const S = sy * W + sx, T = ty * W + tx, DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  if (S === T) return [S];
  asReset(W * D * 4);
  const { best, from, stamp, gen } = AS;
  const get = s => (stamp[s] === gen ? best[s] : Infinity);
  const set = (s, v, f) => { stamp[s] = gen; best[s] = v; from[s] = f; };
  for (let d = 0; d < 4; d++) { set(S * 4 + d, 0, -1); hpush((Math.abs(sx - tx) + Math.abs(sy - ty)) * hw, S * 4 + d); }
  let end = -1, n = 0;
  while (AS.len && n++ < 400000) {
    const s = hpop(), cc = s >> 2, d = s & 3;
    if (cc === T) { end = s; break; }
    const x = cc % W, y = (cc / W) | 0, bs = best[s];
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const nx = x + DX[nd], ny = y + DY[nd];
      if (nx < 0 || ny < 0 || nx >= W || ny >= D) continue;
      const nc = ny * W + nx;
      let step = nc === T || nc === S ? 1 : c[nc];
      if (step === Infinity) continue;
      if (occ[nc]) step = mine[nc] ? step * 0.35 : step + cross;
      const gg = bs + step + (nd !== d ? 2 : 0), ns = nc * 4 + nd;
      if (gg < get(ns)) { set(ns, gg, s); hpush(gg + (Math.abs(nx - tx) + Math.abs(ny - ty)) * hw, ns); }
    }
  }
  if (end < 0) return null;
  const cells = [];
  for (let s = end; s >= 0; s = from[s]) { cells.push(s >> 2); if (from[s] < 0) break; }
  return cells.reverse();
}

// Where a belt can rise from floor p to floor q: the nearest open cell to `a`
// on p with nothing standing on it on any floor it passes, or arrives at
function shaft(L, sh, p, q, a) {
  const gs = [];
  for (let f = Math.min(p, q); f <= Math.max(p, q); f++) gs.push(grid(L, sh, f));
  const g = grid(L, sh, p), W = g.W, D = g.D;
  const ok = c => gs.every(h => { const x = c % W, y = (c / W) | 0; return x < h.W && y < h.D && h.c[y * h.W + x] < 5; });
  const s0 = Math.min(D - 1, Math.max(0, Math.floor(a[1]))) * W + Math.min(W - 1, Math.max(0, Math.floor(a[0])));
  const seen = new Uint8Array(W * D), queue = [s0];
  seen[s0] = 1;
  for (let i = 0; i < queue.length && i < 30000; i++) {
    const c = queue[i];
    if (ok(c)) return [c % W + 0.5, ((c / W) | 0) + 0.5];
    const x = c % W, y = (c / W) | 0;
    [[1, 0], [0, 1], [-1, 0], [0, -1]].forEach(([dx, dy]) => {
      const nx = x + dx, ny = y + dy, nc = ny * W + nx;
      if (nx < 0 || ny < 0 || nx >= W || ny >= D || seen[nc] || !isFinite(g.c[nc])) return;
      seen[nc] = 1; queue.push(nc);
    });
  }
  return a;
}
// what a belt of these items at this rate takes (a sushi belt: belts, as one): your highest tier, or a
// lower one where its limit does the splitting
const crOf = (key, items, rate, legs) => {
  const it = key.startsWith('sushi:') ? [...items].find(i => !FLUIDS.has(i)) || 'Iron_Plate' : [...items][0];
  // a branch whose belt does the splitting: on that tier
  const lim = legs && P_FA?.limits?.size && [...legs].map(l => P_FA.limits.get(legKey(l)));
  if (lim && lim.length && lim.every(t => t && t === lim[0])) {
    const cap = TRANSPORT.belts[lim[0]];
    return { label: `${lim[0].replace('Mk', 'Mk.')} belt`, n: 1, cap, tier: lim[0], fluid: false, limit: true };
  }
  return carrier(it, rate);
};
// how long items take down a way: its routed length (before it's routed, from where the blocks stand;
// a metre at least — nothing is instant) over how fast they go: a belt's speed; a pipe, what it carries
// full over what a metre of it holds
function travel(n, cr) {
  const m = Math.max(1, n.from === n.to ? loopM(lineOf(n.from.line), n.item) : DIST.get(legKey(n)) ?? guess(n));
  const v = cr.fluid ? (cr.cap || 300) / 60 / (LOGISTICS.pipe_m3_per_m || 1.327) : LOGISTICS.belt_speed_mps?.[cr.tier] || 1;
  return Math.round(m / v * 100) / 100;
}
let P_FA = null;                             // the start-up the plan being made is drawn with

// Everything the floors show: blocks, belts (shared runs, with their mergers
// and splitters), lifts, crossings, problems
// The plan last made, kept while nothing it depends on changes (picking a block, hovering: no routing)
let PMEMO = null;
export function plan({ route = true, ripup = true } = {}) {
  const L0 = layout(), { parts: _p, done: _d, ...rest } = L0;
  const key = JSON.stringify([rest, route, ripup, PROGRESS.belt, PROGRESS.pipe, FROZEN ? 1 : 0, !!BOARD, CUR]), FA = factory();
  if (PMEMO && PMEMO.key === key && PMEMO.FA === FA && PMEMO.res === RESULT && PMEMO.logi === LOGISTICS && PMEMO.blocks.length === L0.blocks.length
      && PMEMO.blocks.every((b, i) => b === L0.blocks[i]) && PMEMO.floors.every((f, i) => f === L0.floors[i])) return PMEMO.P;
  const P = makePlan(route, ripup);
  PMEMO = { key, FA: P.FA, res: RESULT, logi: LOGISTICS, blocks: [...L0.blocks], floors: [...L0.floors], P };
  return P;
}
function makePlan(route, ripup) {
  const FA = factory();                       // the splits these shapes are drawn with
  P_FA = FA;
  const L = layout(), { legs: ls, sh } = legs();
  const parts = [], lifts = new Map();
  ls.forEach(n => {
    const [p, q] = n.fl;
    if (!L.floors[p] || !L.floors[q] || n.from === n.to) return;     // back into itself: teed in at each row's end
    if (p === q) { parts.push({ ...n, floor: p }); return; }
    const ov = L.lift_at?.[`${n.key}|${p}|${q}`];            // where you put it: there, or the nearest free spot to it
    const at = shaft(L, sh, p, q, ov || n.a);
    const k = `${at}|${n.key}|${p}|${q}`;
    const lf = lifts.get(k) || { at, key: n.key, items: new Set(), rate: 0, from: p, to: q, legs: new Set() };
    lf.rate += n.rate; lf.items.add(n.item); lf.legs.add(n);
    lifts.set(k, lf);
    parts.push({ ...n, floor: p, b: at }, { ...n, floor: q, a: at });
  });
  // the biggest first: they take the straight ways, the rest join them or go round
  parts.sort((x, y) => y.rate - x.rate);
  const metres = new Map();
  // each floor: its cells' belts — how many items run on each (in the router's memory when it's there) and
  // each item's cells — for the router; which belts and how many of each, for the rest
  const floors = L.floors.map((fl, fi) => {
    const n = Math.max(1, Math.ceil(fl.w * FOUND)) * Math.max(1, Math.ceil(fl.d * FOUND));
    const F = { fi, n, use: new Map(), keys: new Map(), edges: new Map(), nodes: new Map(), ends: [] };
    if (wasmOn()) { F.optr = RW.occ_ptr(fi, n); new Uint8Array(RW.memory.buffer, F.optr, n).fill(0); } else F.occ = new Uint8Array(n);
    return F;
  });
  // each cell: which belts (by item, or sushi belt) run on it, how many of them
  const take = (F, cells, key, d) => {
    const occ = wasmOn() ? new Uint8Array(RW.memory.buffer, F.optr, F.n) : F.occ;
    let ks = F.keys.get(key);
    if (!ks) F.keys.set(key, (ks = new Set()));
    cells.forEach(c => {
      let m = F.use.get(c);
      if (!m) F.use.set(c, (m = new Map()));
      const n = (m.get(key) || 0) + d;
      if (n > 0) { m.set(key, n); ks.add(c); } else { m.delete(key); ks.delete(c); }
      if (!m.size) F.use.delete(c);
      occ[c] = Math.min(255, m.size);
    });
  };
  const todo = route ? parts : [];            // while a block is dragged: no belts until it's dropped
  // a way you've dragged through a point: by way of it, both halves routed, and left as you put it
  const route2 = (F, g, pt) => {
    const v = L.via?.[viaKey(pt)];
    if (!v) return astar(g, pt.a, pt.b, F, pt.key) || [];
    const h1 = astar(g, pt.a, v, F, pt.key) || [], h2 = astar(g, v, pt.b, F, pt.key) || [];
    return [...h1, ...h2.slice(1)];
  };
  todo.forEach(pt => {
    const F = floors[pt.floor];
    pt.cells = route2(F, grid(L, sh, pt.floor), pt);
    take(F, pt.cells, pt.key, 1);
  });
  // a second pass: each way that crosses another, taken up and laid again round the rest (the
  // smallest first) — kept if it crosses less, else put back
  const crosses = (F, cells, key) => cells.filter(c => [...(F.use.get(c)?.keys() || [])].some(k => k !== key)).length;
  for (let pass = 0; pass < (ripup ? 2 : 0); pass++) {
    let better = false;
    [...todo].reverse().forEach(pt => {
      const F = floors[pt.floor], was = crosses(F, pt.cells, pt.key);
      if (!was || L.via?.[viaKey(pt)]) return;
      take(F, pt.cells, pt.key, -1);
      const again = astar(grid(L, sh, pt.floor), pt.a, pt.b, F, pt.key, 16) || [];   // an overpass: two lifts, and the bother
      const now = crosses(F, again, pt.key);
      if (again.length && (now < was || (now === was && again.length < pt.cells.length))) { pt.cells = again; better = true; }
      take(F, pt.cells, pt.key, 1);
    });
    if (!better) break;
  }
  todo.forEach(pt => {
    const F = floors[pt.floor], g = grid(L, sh, pt.floor), cells = pt.cells;
    for (let i = 1; i < cells.length; i++) {
      const u = cells[i - 1], v = cells[i], k = `${pt.key}|${Math.min(u, v)}|${Math.max(u, v)}`;
      const e = F.edges.get(k) || { key: pt.key, u: Math.min(u, v), v: Math.max(u, v), rate: 0, items: new Set(), legs: new Set() };
      e.rate += pt.rate; e.items.add(pt.item); e.legs.add(pt);
      F.edges.set(k, e);
      [[u, 'outs', v], [v, 'ins', u]].forEach(([c, which, other]) => {
        const m = `${pt.key}|${c}`;
        if (!F.nodes.has(m)) F.nodes.set(m, { key: pt.key, c, ins: new Set(), outs: new Set() });
        F.nodes.get(m)[which].add(other);
      });
    }
    const cc = c => [c % g.W + 0.5, ((c / g.W) | 0) + 0.5];
    metres.set(legKey(pt), (metres.get(legKey(pt)) || 0) + cells.length + 2);
    F.ends.push(cells.length ? { key: pt.key, item: pt.item, pts: [pt.a, cc(cells[0])] } : { key: pt.key, item: pt.item, pts: [pt.a, pt.b] });
    if (cells.length) F.ends.push({ key: pt.key, item: pt.item, pts: [cc(cells[cells.length - 1]), pt.b] });
  });
  // straight runs at one rate, per item (or sushi belt)
  floors.forEach((F, fi) => {
    const W = Math.max(1, Math.ceil(L.floors[fi].w * FOUND)), runs = [], byLine = new Map();
    F.edges.forEach(e => {
      const horiz = e.v - e.u === 1, x = e.u % W, y = (e.u / W) | 0;
      const k = `${e.key}|${horiz ? 'h' : 'v'}|${horiz ? y : x}|${e.rate.toFixed(4)}`;
      if (!byLine.has(k)) byLine.set(k, []);
      byLine.get(k).push({ e, at: horiz ? x : y, horiz, x, y });
    });
    byLine.forEach(list => {
      list.sort((p, q) => p.at - q.at);
      let run = null;
      list.forEach(s => {
        if (run && s.at === run.end + 1) { run.end = s.at; s.e.legs.forEach(l => run.legs.add(l)); return; }
        run = { key: s.e.key, items: s.e.items, rate: s.e.rate, horiz: s.horiz, fixed: s.horiz ? s.y : s.x, start: s.at, end: s.at, legs: new Set(s.e.legs) };
        runs.push(run);
      });
    });
    F.runs = runs.map(r => ({ ...r, pts: r.horiz ? [[r.start + 0.5, r.fixed + 0.5], [r.end + 1.5, r.fixed + 0.5]] : [[r.fixed + 0.5, r.start + 0.5], [r.fixed + 0.5, r.end + 1.5]],
                              cr: crOf(r.key, r.items, r.rate, r.legs) }));
    F.junctions = [...F.nodes.values()].filter(n => n.ins.size > 1 || n.outs.size > 1)
      .map(n => ({ at: [n.c % W + 0.5, ((n.c / W) | 0) + 0.5], kind: n.ins.size > 1 ? 'merge' : 'split', key: n.key }));
    // where two belts cross: the smaller goes over, two short lifts (an overpass)
    const over = c => [...F.edges.values()].filter(e => e.u === c || e.v === c).reduce((a, e) => (!a || e.rate < a.rate ? e : a), null);
    F.crossings = [...F.use].filter(([, s]) => s.size > 1).map(([c]) => { const e = over(c); return Object.assign([c % W + 0.5, ((c / W) | 0) + 0.5], { cr: e ? crOf(e.key, e.items, e.rate) : null }); });
    F.metres = F.runs.reduce((a, r) => a + (r.end - r.start + 1) * r.cr.n, 0);
  });
  // problems: off the floor, on top of another
  const bad = new Set();
  L.blocks.forEach((b, i) => {
    const s = sh.get(b);
    if (!s) return;
    const fl = L.floors[b.floor];
    if (!fl || s.box[0] < -1e-6 || s.box[1] < -1e-6 || s.box[0] + s.box[2] > fl.w * FOUND + 1e-6 || s.box[1] + s.box[3] > fl.d * FOUND + 1e-6) bad.add(b);
    L.blocks.slice(i + 1).forEach(o => {
      const t = sh.get(o);
      if (!t || o.floor !== b.floor) return;
      if (s.box[0] < t.box[0] + t.box[2] - 1e-6 && t.box[0] < s.box[0] + s.box[2] - 1e-6
        && s.box[1] < t.box[1] + t.box[3] - 1e-6 && t.box[1] < s.box[1] + s.box[3] - 1e-6) { bad.add(b); bad.add(o); }
    });
  });
  const heights = L.floors.map((_, i) => Math.max(0, ...L.blocks.filter(b => b.floor === i && sh.get(b)).map(b => sh.get(b).h)));
  // a floor is as tall as its tallest machine and a belt layer; a lift rises through each floor between
  const fh = i => (heights[i] || 0) + BELT_LAYER;
  const pump = LOGISTICS.parts?.[PROGRESS.pipe === 'Mk1' ? 'Pipeline_Pump_Mk1' : 'Pipeline_Pump_Mk2'] ? (PROGRESS.pipe === 'Mk1' ? 1 : 2) : 1;
  const pumpP = LOGISTICS.parts?.[`Pipeline_Pump_Mk${pump}`] || { head_m: pump === 1 ? 20 : 50, power_mw: pump === 1 ? 4 : 8 };
  const lfs = [...lifts.values()].map(l => {
    const lo = Math.min(l.from, l.to), hi = Math.max(l.from, l.to), cr = crOf(l.key, l.items, l.rate, l.legs);
    let rise = 0;
    for (let i = lo; i < hi; i++) rise += fh(i);
    // a pipe going up needs pumps: one for each head lift it climbs (going down, none)
    const pumps = cr.fluid && l.to > l.from ? Math.ceil(rise / pumpP.head_m - 1e-9) * cr.n : 0;
    return { ...l, cr, rise, pumps, pump: `Pipeline_Pump_Mk${pump}`, pumpMW: pumps * (pumpP.power_mw || 0) };
  });
  // lifts of one item from one spot the same way are one riser, tapped at each floor: as long as the
  // tallest, as big as all of it at the bottom, pumped for the whole climb
  const risers = new Map();
  lfs.forEach(l => {
    const k = `${l.at}|${l.key}|${l.from}|${l.to > l.from ? 'up' : 'down'}`, r = risers.get(k);
    if (!r) risers.set(k, { ...l, lifts: [l] });
    else { r.lifts.push(l); r.rate += l.rate; r.rise = Math.max(r.rise, l.rise); }
  });
  const rs = [...risers.values()].map(r => {
    const cr = crOf(r.key, r.lifts[0].items, r.rate, r.legs), up = r.to > r.from;
    // what it climbs with no pump: the head lift of what puts it out — a refinery, blender or packager
    // (10 m), an extractor bringing it from the factory's own nodes (10 m); from elsewhere, none
    const free = Math.min(...[...r.legs].map(n => (n.from === 'IN' ? ((SC.resource_nodes || []).some(x => x.resource === n.item) ? 10 : 0)
      : HEAD_LIFT[lineOf(n.from.line)?.machine] || 0)));
    const pumps = cr.fluid && up ? Math.ceil(Math.max(0, r.rise - (isFinite(free) ? free : 0)) / pumpP.head_m - 1e-9) * cr.n : 0;
    r.lifts.forEach(l => { l.pumps = pumps; l.riser = r; });          // shown on each lift: its riser's
    return { ...r, cr, pumps, pumpMW: pumps * (pumpP.power_mw || 0) };
  });
  // each way's length, for how long items take down it: on the floors, and up or down its lift
  lfs.forEach(l => l.legs.forEach(n => metres.set(legKey(n), (metres.get(legKey(n)) || 0) + l.rise)));
  DIST.clear(); metres.forEach((m, k) => DIST.set(k, m));
  const out = { L, sh, floors, lifts: lfs, risers: rs, bad, heights, fh, FA, docks: [...new Set(ls.map(n => n.dock).filter(Boolean))] };
  out.parts = partsOf(out);
  return out;
}

// ── What it takes to build ──
// Everything besides the machines: belts and lifts by tier, pipes, splitters
// and mergers (manifolds, balancers, where belts join and part), sushi…
function partsOf(P, only = null) {        // only: one floor's
  const count = {}, metres = { belt: {}, lift: {}, pipe: {} };
  const add = (k, n = 1) => { if (n > 0) count[k] = (count[k] || 0) + n; };
  const run = (cr, m, lift) => { if (!cr?.tier || !(m > 0)) return; const d = metres[cr.fluid ? 'pipe' : lift ? 'lift' : 'belt']; d[cr.tier] = (d[cr.tier] || 0) + m * (cr.n || 1); };
  const len = r => Math.max(r[2], r[3]);
  let mw = 0;
  P.sh.forEach((s, b) => {
    if (only != null && b.floor !== only) return;
    const f = s.f, N = f.machines_final, n = b.count;
    // a dedicated block at its own clock: a machine's power goes as its clock to the 1.32
    const p100 = (f.power_mw || 0) / ((f.layout?.length ? f.layout : [{ count: N, clock_pct: f.clock_pct || 100 }]).reduce((a, g) => a + g.count * ((+g.clock_pct || 100) / 100) ** 1.321928, 0) || 1);
    mw += b.clock ? p100 * n * (b.clock / 100) ** 1.321928 : (f.power_mw || 0) * n / N;
    const ws = wsum(b), crIn = it => carrier(it, f.inputs[it] / N * ws), crOut = it => carrier(it, f.outputs[it] / N * ws);
    s.lanes.forEach(x => run(x.dir === 'in' ? crIn(x.item) : crOut(x.item), len(x.r)));
    s.feeders.forEach(x => run(crIn(x.item), len(x.r)));
    s.collectors.forEach(x => run(crOut(x.item), len(x.r)));
    s.stubs.forEach(x => run(carrier(x.item, 1), Math.abs(x.a[0] - x.b[0]) + Math.abs(x.a[1] - x.b[1])));
    s.feeds.forEach(x => run(carrier(x.item, f.inputs[x.item] / N * ws * x.share), x.m));
    s.loops.forEach(x => run(crOut(x.item), x.m * s.rows));
    // manifolds: a splitter before each machine but a group's last; the feeder parts at each row after the first
    // (on a pipe, a junction for each splitter or merger)
    const sp = it => (FLUIDS.has(it) ? 'Pipeline_Junction_Cross' : 'Conveyor_Splitter'), mg = it => (FLUIDS.has(it) ? 'Pipeline_Junction_Cross' : 'Conveyor_Merger');
    s.ins.forEach(it => { add(sp(it), s.sizes.reduce((a, g) => a + g - 1, 0) + s.rows - 1); });
    s.outs.forEach(it => { add(mg(it), n - 1 + s.rows - 1); });
    if (s.bal) s.balIns.forEach(it => { add(sp(it), s.bal.splitters); add(mg(it), s.bal.mergers); });
    const solids = s.ins.filter(it => !FLUIDS.has(it));
    // a sushi belt sorted by Smart Splitters, an item an output (two off each, the rest on through its middle;
    // the last takes three), each lane ending in one (its overflow to a sink)
    if (b.sushi && solids.length > 1) add('Smart_Splitter', sorters(solids.length) + solids.length);
  });
  // between blocks: the runs, the ends to the ports, where belts join and part; lifts and their pumps
  P.floors.forEach((F, fi) => {
    if (only != null && fi !== only) return;
    F.runs.forEach(r => run(r.cr, r.end - r.start + 1));
    F.ends.forEach(e => run(carrier(e.item, 1), Math.abs(e.pts[0][0] - e.pts[1][0]) + Math.abs(e.pts[0][1] - e.pts[1][1])));
    F.junctions.forEach(j => add(FLUIDS.has(j.key) ? 'Pipeline_Junction_Cross' : j.kind === 'merge' ? 'Conveyor_Merger' : 'Conveyor_Splitter'));
    (P.FA?.prio || []).forEach(x => { if (x.b.floor === fi) add('Priority_Merger'); });
    (P.FA?.over || []).forEach(x => { if (x.b.floor === fi) add('Smart_Splitter'); });
    (P.FA?.dist || []).forEach(x => {
      if (x.b.floor !== fi) return;
      if (x.kind === 'valve') { add('Valve', x.valves.filter(v => v != null).length); return; }
      if (FLUIDS.has(x.item)) return;
      const k = x.to.length;
      // the plain splitters where its belts part, counted with the routes: the chain's are Smart Splitters,
      // a balancer for more than 2 or 3 takes its tree
      if (x.kind === 'limit') return;            // plain splitters where the belts part: counted with the routes
      if (x.kind === 'chain') { add('Smart_Splitter', k - 1); count.Conveyor_Splitter = Math.max(0, (count.Conveyor_Splitter || 0) - (k - 1)); }
      else { const bl = balancer(x.k); add('Conveyor_Splitter', Math.max(0, bl.splitters - (k - 1))); add('Conveyor_Merger', bl.mergers + x.n.reduce((a, v) => a + v - 1, 0)); }
    });
    F.crossings.forEach(x => run(x.cr, 8, true));           // an overpass: up 4 m and down again
  });
  // a lift costs by its height, rounded up to an even number of metres
  P.risers.forEach(r => { if (only != null && r.from !== only) return; run(r.cr, r.cr.fluid ? r.rise : Math.ceil(r.rise / 2 - 1e-9) * 2, true); add(r.pump, r.pumps); mw += r.pumpMW; });
  add('Foundation', P.L.floors.reduce((a, f, i) => a + (only == null || i === only ? f.w * f.d : 0), 0));
  // the stations at the docks
  (P.docks || []).forEach(d => { if (only == null || d.floor === only) Object.entries(station(d).parts).forEach(([k, n]) => add(k, n)); });
  // a row each: how many (or metres) and what one (or a metre) takes; and what all of it costs
  const rows = {};
  ['belt', 'lift', 'pipe'].forEach(kind => Object.entries(metres[kind]).forEach(([t, m]) => {
    rows[`${kind}:${t}`] = { n: Math.ceil(m - 1e-9), unit: 'm', cost: LOGISTICS[`${kind}_per_m`]?.[t] || {} };
  }));
  Object.entries(count).forEach(([k, n]) => { rows[k] = { n, unit: '', cost: LOGISTICS.parts?.[k]?.cost || {} }; });
  const cost = pick => {
    const m = {};
    Object.entries(rows).forEach(([k, r]) => Object.entries(r.cost).forEach(([it, a]) => { m[it] = (m[it] || 0) + a * pick(k, r); }));
    Object.keys(m).forEach(k => { m[k] = Math.ceil(m[k] - 1e-9); if (!m[k]) delete m[k]; });
    return m;
  };
  return { count, metres, rows, cost, materials: cost((k, r) => r.n), mw };
}

// ── Laying it out by itself ──
// What isn't placed: line by line in build order, a block each, down the floor;
// a floor that's full makes the next one…
export function autoLay() {
  const was = FROZEN;
  FROZEN = was || factory();                  // the splits held while blocks go down, worked out once after
  try { autoLay0(); } finally { FROZEN = was; }
}
function autoLay0() {
  const L = layout();
  let floor = 0, y = 0;
  const used = L.blocks.filter(b => b.floor === floor).map(b => shape(b).box);
  if (used.length) y = Math.max(...used.map(r => r[1] + r[3])) + 2;
  newBlocks().forEach(b => {
    const f = lineOf(b.line);
    Object.assign(b, { floor, x: 2, y });
    b.cols = autoCols(f, b.count);
    let s = shape(b);
    if (y + s.D > L.floors[floor].d * FOUND && y > 0) {
      floor++; y = 0;
      if (!L.floors[floor]) L.floors.push({ ...L.floors[floor - 1] });
      Object.assign(b, { floor, y: 0 });
      s = shape(b);
    }
    L.blocks.push(b);
    y += s.D + 2;
  });
}
// a dedicated block, in words: its clock, and where all of it goes
const dedTxt = b => {
  if (!b.clock) return '';
  const to = t => { const o = layout().blocks.find(x => x.tag === t || x.line === t); return o ? `${rname(lineOf(o.line))}${o.clock ? ` (its ${o.count}-machine block)` : ''}` : t; };
  return `, every machine at ${num(b.clock)}%${b.ded ? ` — all its ${Object.entries(b.ded).map(([it, t]) => `${esc(itemName(it))} to ${[].concat(t).map(x => esc(to(x))).join(' and ')}`).join(', ')}` : ' — what goes out of the factory'}`;
};
const nextId = () => 1 + Math.max(0, ...layout().blocks.map(b => b.id || 0));
// A line whose product goes to several blocks in shares no balancer gives exactly (not alike, not whole
// shares of up to 48): a block of its own for each taker block, from the line's machines (a machine or two
// more where rounding each to whole machines needs them), each at the clock that makes exactly what that block takes and all of it to that block (what
// goes out of the factory, one more block) — nothing to split, so no block waits on another's stacks
// filling. Worked out from the last lines back, so a taker split this way is fed this way too.
const tagOf = b => b.tag || `#${b.id}`;
function dedicated(f, left, takers) {
  // by its one solid product (what else it makes, fluids, still goes out through valves: exact)
  const it = solidOut(f);
  if (!it || left !== f.machines_final || !evenable(f) || takers.length < 2) return null;
  const made = f.outputs[it];
  if (lines().filter(g => g.outputs?.[it] > 0).length > 1) return null;      // one line makes it
  const rates = takers.map(t => t.rate), used = rates.reduce((a, v) => a + v, 0), rest = made - used;
  if (rest < -1e-6 * made) return null;
  for (let m = takers.length; m <= 48; m++)
    if (rest < 1e-9 && rates.every(r => { const v = r / used * m; return v >= 1 - 1e-9 && Math.abs(v - Math.round(v)) < 1e-6 * m; })) return null;
  const N = f.machines_final, max = made / N * 100 / avgClock(f);           // a machine's at 100%
  // a block a taker (and one for what goes out of the factory); each whole machines at 100% at most — where
  // that's more than the plan's, a machine or two more, every one slower: the same made in all
  const groups = takers.map(t => ({ tags: [t.tag], rate: t.rate }));
  if (rest > 1e-6) groups.push({ tags: null, rate: rest });
  const m = groups.map(g => Math.ceil(g.rate / max - 1e-9));
  for (let spare = N - m.reduce((a, v) => a + v, 0); spare > 0; spare--) { let j = 0; groups.forEach((g, i) => { if (g.rate / m[i] > groups[j].rate / m[j]) j = i; }); m[j]++; }   // the busiest gets the spare
  return groups.map((g, j) => ({ count: m[j], clock: Math.round(g.rate / (m[j] * max) * 1e6) / 1e4, ...(g.tags ? { ded: { [it]: g.tags.length === 1 ? g.tags[0] : g.tags } } : {}) }));
}
const solidOut = f => { const o = Object.keys(f.outputs || {}), s = o.filter(x => !FLUIDS.has(x)); return s.length === 1 ? s[0] : null; };
// The blocks for every line not yet placed: from the last lines back (a taker's blocks known before its
// makers'), in build order, with ids
function newBlocks() {
  const L = layout(), ls = lines(), made = [];
  let id = nextId();
  [...ls].reverse().forEach(f => {
    const left = f.machines_final - placed(f.recipe_key);
    if (left <= 0) return;
    const it = solidOut(f);
    const takers = !it ? [] : [...L.blocks, ...made].filter(b => b.line !== f.recipe_key && lineOf(b.line)?.inputs?.[it] > 0)
      .map(b => ({ tag: tagOf(b), rate: lineOf(b.line).inputs[it] / lineOf(b.line).machines_final * wsum(b) }));
    (dedicated(f, left, takers) || [{ count: left }]).forEach(p => {
      const b = { id: id++, line: f.recipe_key, floor: 0, x: 0, y: 0, rot: 0, ...p };
      b.tag = `#${b.id}`;
      made.push(b);
    });
  });
  const rank = new Map(ls.map((f, i) => [f.recipe_key, i]));
  return made.sort((a, b) => rank.get(a.line) - rank.get(b.line) || a.id - b.id);
}

// Tidy: every block laid out again — what isn't placed gets a block first —
// packed in shelves across the floor (a floor on top when one's full), in a few
// orders, then each block flipped end for end where that's better; the layout…
const cost = P => P.floors.reduce((a, F) => a + F.metres + 30 * F.crossings.length, 0) + 40 * P.lifts.length
  + 1e5 * P.bad.size + 400 * P.L.floors.length;
// Tidy gives the page a moment between tries (a big factory takes a while: never frozen), and says how far
const tick = () => new Promise(r => setTimeout(r, 0));
export async function tidy(step = () => {}) {
  const L = layout(), f0 = { w: L.floors[0].w, d: L.floors[0].d };
  // the splits held while blocks are cut to fit (each cut would work the whole start-up out again)
  FROZEN = factory();
  try { cutToFit(L, f0); } finally { FROZEN = null; }
  const bs = L.blocks.filter(b => lineOf(b.line) && !b.pin);
  if (!bs.length) return;
  FROZEN = factory();                         // the splits, once: where the blocks go barely changes them
  try { await lay(L, f0, bs, step); } finally { FROZEN = null; }
  CUR = 0;
}
function cutToFit(L, f0) {
  newBlocks().forEach(b => { b.cols = autoCols(lineOf(b.line), b.count); L.blocks.push(b); });
  // a block too deep for a floor: as many rows as fit, the rest a block of its own (for the floor above)
  for (let i = 0; i < L.blocks.length; i++) {
    const b = L.blocks[i];
    if (!lineOf(b.line) || b.pin) continue;           // a pinned block stays as you put it
    delete b.cols; b.rot = 0;
    const s = shape(b), room = f0.d * FOUND - 6;
    if (s.D <= room || s.rows < 2) continue;
    const fit = Math.max(1, Math.floor(room / (s.D / s.rows))) * s.cols;
    if (fit >= b.count) continue;
    L.blocks.splice(i + 1, 0, { id: nextId(), line: b.line, floor: 0, x: 0, y: 0, count: b.count - fit, rot: 0, ...(b.sushi ? { sushi: true } : {}), ...(b.clock ? { clock: b.clock } : {}), ...(b.ded ? { ded: { ...b.ded } } : {}), ...(b.tag ? { tag: b.tag } : {}) });
    b.count = fit;
  }
}
async function lay(L, f0, bs, step) {
  const rank = new Map(lines().map((f, i) => [f.recipe_key, i]));
  const pack = order => {
    const M = 3, W = f0.w * FOUND - M, D = f0.d * FOUND - M;     // a margin round the floor and between blocks: room for belts
    let floor = 0, x = M, y = M, shelf = 0;
    // the pinned blocks, where they are: room kept round them
    const held = L.blocks.filter(b => b.pin && lineOf(b.line)).map(b => ({ floor: b.floor, r: shape(b).box }));
    const hits = (fl, bx, by, w, d) => held.find(h => h.floor === fl && bx < h.r[0] + h.r[2] + M && h.r[0] < bx + w + M && by < h.r[1] + h.r[3] + M && h.r[1] < by + d + M);
    order.forEach(b => {
      Object.assign(b, { floor, x: 0, y: 0 });
      delete b.cols;                            // as many to a row as fit across the floor (along it, turned), its split's room and all
      b.cols = autoCols(lineOf(b.line), b.count, shape(b).BW, (b.rot || 0) % 2 ? f0.d : f0.w);
      const s = shape(b);
      for (let guard = 0; guard < 400; guard++) {
        if (x > M && x + s.W > W) { x = M; y += shelf + M; shelf = 0; }
        if (y > M && y + s.D > D) { floor++; x = M; y = M; shelf = 0; }
        const h = hits(floor, x, y, s.W, s.D);
        if (!h) break;
        x = h.r[0] + h.r[2] + M;                // past the pinned one
        shelf = Math.max(shelf, Math.min(s.D, h.r[1] + h.r[3] - y));
      }
      Object.assign(b, { floor, x, y });
      x += s.W + M; shelf = Math.max(shelf, s.D);
    });
    const top = Math.max(floor, ...held.map(h => h.floor));
    L.floors = Array.from({ length: top + 1 }, (_, i) => ({ ...f0, ...(L.floors[i]?.outside ? { outside: true } : {}) }));
  };
  const snap = () => bs.map(b => ({ b, floor: b.floor, x: b.x, y: b.y, rot: b.rot || 0, cols: b.cols }));
  const put = sn => {
    sn.forEach(o => Object.assign(o.b, { floor: o.floor, x: o.x, y: o.y, rot: o.rot, cols: o.cols }));
    const top = Math.max(...sn.map(o => o.floor), ...L.blocks.filter(b => b.pin).map(b => b.floor));
    L.floors = Array.from({ length: 1 + top }, (_, i) => ({ ...f0, ...(L.floors[i]?.outside ? { outside: true } : {}) }));
  };
  const build = [...bs].sort((a, b) => (rank.get(a.line) ?? 0) - (rank.get(b.line) ?? 0));
  const big = [...bs].sort((a, b) => shape(b).D - shape(a).D);
  const lim = L.fill_limit > 0 ? L.fill_limit : null, held = FROZEN, T0 = performance.now();
  // Judged first by estimate — each way straight from port to port (a floor up or down 15 m, a lift),
  // and with a fill limit how soon it comes up on those lengths — in moments; routed only for the
  // finalists. Routing is what takes the time (seconds a layout on a big factory)
  const guessed = fn => { const keep = new Map(DIST); DIST.clear(); try { return fn(); } finally { DIST.clear(); keep.forEach((v, k) => DIST.set(k, v)); } };
  const startT = () => { FROZEN = null; try { return factory(held.budget); } finally { FROZEN = held; } };   // the splits held; what's loaded by hand worked out for where the blocks stand
  const late = FA => (lim == null || !held ? 0 : isFinite(FA.t) ? 10 * FA.t + 1000 * Math.max(0, FA.t - lim) : 1e7);
  const estimate = () => guessed(() => {
    let m = 0, lifts = 0;
    for (const n of links()) {
      const p = n.from === 'IN' ? n.dock.at : shape(n.from).out[n.item], q = n.to === 'OUT' ? n.dock.at : shape(n.to).in[n.item];
      if (!p || !q) continue;
      const df = Math.abs((n.fl[0] ?? 0) - (n.fl[1] ?? 0));
      m += Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + df * 15; lifts += df ? 1 : 0;
    }
    return m + 40 * lifts + 400 * L.floors.length + late(startT());
  });
  // (each layout's start-up kept from when it was routed: the routes are the last one's after)
  let lastFA = null;
  const routed = () => { const c = cost(plan({ ripup: false })); lastFA = startT(); return c + late(lastFA); };
  // each block right after what feeds it, down each chain in turn (the plan's own flows): a chain side by side
  const lk = links(), feeders = b => [...new Set(lk.filter(n => n.to === b && n.from !== 'IN' && n.from !== b && bs.includes(n.from)).map(n => n.from))];
  const chain = [], seen = new Set(), walk = b => { if (seen.has(b)) return; seen.add(b); feeders(b).forEach(walk); chain.push(b); };
  [...build].reverse().forEach(walk);
  const cands = [];
  // the heaviest flows end to end: each block just after the one it takes the most belts or pipes from (the
  // fuel down its pipes: refineries, packagers, generators side by side)
  const heavy = [], hs = new Set(), wt = n => carrier(n.item, n.rate).n || 1;
  const outOf = b => lk.filter(n => n.from === b && bs.includes(n.to) && n.to !== b).sort((x, y) => wt(y) - wt(x));
  const hwalk = b => { if (hs.has(b)) return; hs.add(b); heavy.push(b); outOf(b).forEach(n => hwalk(n.to)); };
  const into = b => lk.filter(n => n.to === b && bs.includes(n.from) && n.from !== b).reduce((a, n) => a + wt(n), 0);
  [...bs].sort((x, y) => outOf(y).reduce((a, n) => a + wt(n), 0) - into(y) - (outOf(x).reduce((a, n) => a + wt(n), 0) - into(x))).forEach(hwalk);
  for (const rot of [0, 1]) for (const order of [build, [...build].reverse(), big, chain, heavy]) {
    bs.forEach(b => { b.rot = rot; });
    pack(order);
    cands.push({ e: estimate(), sn: snap(), order });
  }
  step(1, 4); await tick();
  // the two likeliest, routed — and the heaviest flows end to end, whatever the estimate (straight lines
  // can't see what a long pipe costs the start-up)
  let best = null;
  const top2 = cands.sort((a, b) => a.e - b.e).slice(0, 2), hv = cands.filter(c => c.order === heavy && !top2.includes(c))[0];
  for (const c of hv ? [...top2, hv] : top2) {
    put(c.sn);
    const r = routed();
    if (!best || r < best.c) best = { c: r, sn: c.sn, order: c.order, FA: lastFA };
  }
  put(best.sn);
  step(2, 4); await tick();
  // flip each end for end (inputs on the other side) where its ways come out shorter that way round; the
  // lot routed once, kept if it's better
  const ls = links(), est = b => ls.reduce((a, n) => {
    if (n.from !== b && n.to !== b) return a;
    const p = n.from === 'IN' ? n.dock.at : shape(n.from).out[n.item], q = n.to === 'OUT' ? n.dock.at : shape(n.to).in[n.item];
    return p && q ? a + Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) : a;
  }, 0);
  const flips = best.order.filter(b => { const e0 = est(b); b.rot = ((b.rot || 0) + 2) % 4; const e1 = est(b); if (e1 < e0 - 1) return true; b.rot = ((b.rot || 0) + 2) % 4; return false; });
  if (flips.length) {
    pack(best.order);
    const r = routed();
    if (r < best.c - 1e-6) best = { ...best, c: r, sn: snap(), FA: lastFA }; else put(best.sn);
  }
  step(3, 4); await tick();
  // With a fill limit it's over: the way that comes up last goes first — its blocks from where it starts
  // to where it ends, each just after the blocks feeding it, side by side on a shelf at the floor's corner
  // (its docks come in there) — then the next slowest, while it's late and it helps; judged on estimate,
  // routed once to keep it
  if (lim == null || !held) return;
  let FA = guessed(startT), front = [], sn = null, order = best.order;
  for (let round = 0; round < 4 && FA.t > lim; round++) {
    const path = [];
    let b = [...FA.done].reduce((m, x) => (!m || x[1] > m[1] ? x : m), null)?.[0];
    for (let k = 0; b && k < 40 && !path.includes(b); k++) {
      path.unshift(b);
      const n = lk.filter(n => n.to === b && n.from !== 'IN' && n.from !== b)
        .reduce((m, n) => { const a = (FA.done.get(n.from) || 0) + guess(n) / 10; return !m || a > m.a ? { n, a } : m; }, null);
      b = n?.n.from;
    }
    const add = [];
    path.filter(x => bs.includes(x)).forEach(x => { feeders(x).forEach(y => { if (!add.includes(y) && !front.includes(y)) add.push(y); }); if (!add.includes(x) && !front.includes(x)) add.push(x); });
    if (!add.length) break;
    const o = [...front, ...add, ...best.order.filter(x => !front.includes(x) && !add.includes(x))];
    pack(o);
    const F2 = guessed(startT);
    if (!(F2.t < FA.t - 1)) break;
    FA = F2; front = [...front, ...add]; sn = snap(); order = o;
  }
  if (sn) {
    put(sn);
    const r = routed();
    if (r < best.c - 1e-6) best = { ...best, c: r, sn, order, FA: lastFA }; else put(best.sn);
  }
  // then, while there's time: down the slowest way, its longest belt or pipe (the fuel to the generators) —
  // the block it goes to packed just after the one it comes from, or that one just before it; routed, kept
  // if it's better
  for (let round = 0, tried = new Set(); round < 6 && performance.now() - T0 < 22000; round++) {
    put(best.sn);
    const FA = best.FA;
    if (!isFinite(FA.t) || FA.t <= lim) break;
    const legs = [];
    for (let b = [...FA.done].reduce((m, x) => (!m || x[1] > m[1] ? x : m), null)?.[0], k = 0; b && k < 40; k++) {
      const n = lk.filter(n => n.to === b && n.from !== 'IN' && n.from !== b)
        .reduce((m, n) => { const a = (FA.done.get(n.from) || 0) + travel(n, carrier(n.item, n.rate)); return !m || a > m.a ? { n, a } : m; }, null)?.n;
      if (!n) break;
      legs.push(n); b = n.from;
    }
    const n = legs.filter(n => bs.includes(n.from) && bs.includes(n.to) && !tried.has(n)).sort((x, y) => travel(y, carrier(y.item, y.rate)) - travel(x, carrier(x.item, x.rate)))[0];
    if (!n || travel(n, carrier(n.item, n.rate)) < 5) break;
    tried.add(n);
    const o = best.order, without = x => o.filter(y => y !== x);
    const tries = [(w => { const i = w.indexOf(n.from) + 1; return [...w.slice(0, i), n.to, ...w.slice(i)]; })(without(n.to)),
                   (w => { const i = w.indexOf(n.to); return [...w.slice(0, i), n.from, ...w.slice(i)]; })(without(n.from))];
    for (const t of tries) {
      if (performance.now() - T0 > 22000) break;
      pack(t);
      const r = routed();
      if (r < best.c - 1e-6) best = { ...best, c: r, sn: snap(), order: t, FA: lastFA };
    }
    step(3 + (round + 1) / 6, 4); await tick();
  }
  put(best.sn);
  step(4, 4); await tick();
}

// More than three floors on foundations this size: the smallest square floor that holds every line
// as one block, all of it on three floors or fewer (blocks with room round them, either way round)
const RMEMO = new Map();
function roomier() {
  const L = layout();
  if (L.floors.length <= 3 || !lines().length) return null;
  const now = Math.max(...L.floors.map(f => Math.max(f.w, f.d)));
  const key = [now, L.floors.length, L.fill_limit, ...lines().map(f => `${f.recipe_key}:${f.machines_final}`)].join('|');
  if (RMEMO.has(key)) return RMEMO.get(key);
  let out = null;
  for (let S = now + 1; S <= 60 && !out; S++) {
    const room = S * FOUND - 6;
    let area = 0, fits = true;
    for (const f of lines()) {
      const b = { id: -1, line: f.recipe_key, floor: 0, x: 0, y: 0, count: f.machines_final, rot: 0 };
      b.cols = autoCols(f, b.count, shape({ ...b, cols: 1 }).BW, S);
      const sh = shape(b);
      if (Math.min(sh.W, sh.D) > room || Math.max(sh.W, sh.D) > room * 3) { fits = false; break; }
      area += (sh.W + 3) * (sh.D + 3);
    }
    const floors = Math.ceil(area * 1.15 / (S * FOUND) ** 2);
    if (fits && floors <= 3) out = { S, floors };
  }
  RMEMO.set(key, out);
  return out;
}

// ── Your base, from your save ──
// Where the save has this factory's machines (each counted to the factory whose nodes are nearest, as
// the build sheet does): each height a floor, each line's machines standing together a block — as many…
async function fromSave() {
  if (!BUILT.key) { alert('Save this factory first: its machines are found by its name.'); return; }
  let d = await fetch(`/api/save-layout?factory=${encodeURIComponent(BUILT.key)}`).then(r => r.json()).catch(() => ({ read: false }));
  if (!d.read || d.old) {                       // no save read, or read before heights were kept: read it now
    const f = await new Promise(res => {
      const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.sav' });
      inp.addEventListener('change', () => res(inp.files[0] || null));
      inp.click();
    });
    if (!f) return;
    try { await (await import('./unlocks.js')).uploadSave(f); } catch (e) { alert(String(e.message || e)); return; }
    d = await fetch(`/api/save-layout?factory=${encodeURIComponent(BUILT.key)}`).then(r => r.json());
  }
  const ms = (d.machines || []).filter(m => lineOf(m.line) && m.z != null);
  if (!ms.length) { alert(`Your save${d.file ? ` (${d.file})` : ''} has none of this factory's machines yet.`); return; }
  const L = layout();
  if (L.blocks.length && !confirm(`Lay it out as your save has it (${ms.length} machines)? What's on the floors now is replaced — undo puts it back.`)) return;
  L.blocks = layoutFrom(ms, L);
  CUR = 0; SEL = null; fit(); changed();
}
// machines [{line, m, x, y, z, yaw}] (map metres) → floors on L, and pinned blocks
function layoutFrom(ms, L) {
  // floors: heights more than 4 m apart
  const zs = [...new Set(ms.map(m => m.z))].sort((a, b) => a - b), level = [];
  zs.forEach(z => { if (!level.length || z - level[level.length - 1][0] > 4) level.push([z]); else level[level.length - 1].push(z); });
  const floorOf = z => level.findIndex(l => l.includes(z));
  const size = m => MACHINE_SIZE[m] || [8, 8, 8];
  const x0 = Math.min(...ms.map(m => m.x - Math.max(...size(m.m).slice(0, 2)) / 2)) - FOUND;
  const y0 = Math.min(...ms.map(m => m.y - Math.max(...size(m.m).slice(0, 2)) / 2)) - FOUND;
  const x1 = Math.max(...ms.map(m => m.x + Math.max(...size(m.m).slice(0, 2)) / 2)) + FOUND;
  const y1 = Math.max(...ms.map(m => m.y + Math.max(...size(m.m).slice(0, 2)) / 2)) + FOUND;
  const fw = Math.min(60, Math.ceil((x1 - x0) / FOUND) + 1), fd = Math.min(60, Math.ceil((y1 - y0) / FOUND) + 1);
  L.floors = level.map((_, i) => ({ w: fw, d: fd, ...(i === 0 ? { outside: true } : {}) }));
  // blocks: a line's machines on a floor, standing within reach of each other
  const blocks = [];
  let id = 1;
  const groups = {};
  ms.forEach(m => { (groups[`${m.line}|${floorOf(m.z)}`] = groups[`${m.line}|${floorOf(m.z)}`] || []).push(m); });
  Object.entries(groups).forEach(([k, g]) => {
    const [line, fl] = [k.slice(0, k.lastIndexOf('|')), +k.slice(k.lastIndexOf('|') + 1)];
    const reach = Math.max(...size(g[0].m).slice(0, 2)) + 8, seen = new Set();
    g.forEach(m0 => {
      if (seen.has(m0)) return;
      const c = [m0]; seen.add(m0);
      for (let i = 0; i < c.length; i++) g.forEach(m => { if (!seen.has(m) && Math.hypot(m.x - c[i].x, m.y - c[i].y) <= reach) { seen.add(m); c.push(m); } });
      // the way most of them face, a quarter turn at a time; as many to a row as stand in one
      const turns = c.map(m => ((Math.round((m.yaw || 0) / 90) % 4) + 4) % 4), rot = [0, 1, 2, 3].sort((a, b) => turns.filter(t => t === b).length - turns.filter(t => t === a).length)[0];
      const across = rot % 2 ? m => m.x : m => m.y, tol = Math.min(...size(m0.m).slice(0, 2)) / 2;
      const rows = [];
      [...c].sort((a, b) => across(a) - across(b)).forEach(m => { const r = rows.find(r => Math.abs(across(r[0]) - across(m)) <= tol); if (r) r.push(m); else rows.push([m]); });
      const b = { id: id++, line, floor: fl, x: 0, y: 0, count: c.length, rot, cols: Math.max(...rows.map(r => r.length)), pin: true };
      const sh = shape(b), cx = c.reduce((a, m) => a + m.x, 0) / c.length - x0, cy = c.reduce((a, m) => a + m.y, 0) / c.length - y0;
      Object.assign(b, { x: Math.round(cx - sh.W / 2), y: Math.round(cy - sh.D / 2) });
      const s2 = shape(b);                        // where its box ended up: moved so its machines' middle is theirs
      b.x += Math.round(cx - (s2.box[0] + s2.box[2] / 2)); b.y += Math.round(cy - (s2.box[1] + s2.box[3] / 2));
      blocks.push(b);
    });
  });
  return blocks;
}

// ── A build guide: floor by floor, in the order you'd build it ──
// One factory's part of the guide: what it mines, what it brings in, and floor by floor what to build
function guideSection() {
  const P0 = plan(), FA = P0.FA, L = P0.L, DK = [...new Set(links().map(n => n.dock).filter(Boolean))];
  const box = t => `<li><span class="ck"></span><span>${t}</span></li>`;
  const pn = k => { const [kind, t] = k.split(':'); return t ? `${{ belt: 'Belt', lift: 'Lift', pipe: 'Pipe' }[kind]} ${t.replace('Mk', 'Mk.')}` : PNAME[k] || k.replace(/_/g, ' '); };
  const ex = Object.entries(RESULT.extractor_build || {}).map(([m, e]) => box(`${e.count} × ${esc(m.replace(/_/g, ' ').replace(/Mk(\d)/, 'Mk.$1'))}`));
  const from = (SC.from_factories || []).filter(x => x.factory).map(x => box(`${esc(itemName(x.item))} ${num(x.rate)}/min from ${esc(x.factory)}`));
  const prime = (FA.seeds || []).map(x => box(`Prime the ${esc(itemName(x.item))} loop with <b>${num(x.n)} ${esc(itemName(x.item))}</b> — nothing comes in from outside, so from empty nothing would go round it: load ${esc(rname(lineOf(x.b.line)))} and each machine after it on the loop with a stack, the rest onto its belts`));
  // a slow line loaded by hand: what one craft takes in each machine (or a few), so it needn't wait to stock up
  const hand = (FA.loads || []).map(x => box(`Load ${esc(rname(lineOf(x.b.line)))} (its ${x.b.count}-machine block) by hand: <b>${Object.entries(x.items).map(([it, n]) => `${num(n)} ${esc(itemName(it))}`).join(', ')}</b> — ${x.crafts === 1 ? 'a craft' : `${x.crafts} crafts`}' worth in each machine, so it runs as soon as it's built instead of waiting to stock up`));
  prime.push(...hand);
  const pre = [['Mining', ex], ['Brought in from your other factories', from], ['Before you start it', prime]].filter(([, li]) => li.length)
    .map(([h, li]) => `<h3>${h}</h3><ul>${li.join('')}</ul>`).join('');
  const floors = L.floors.map((flr, fi) => {
    const k = Math.min(6, 680 / (flr.w * FOUND)), X = v => 30 + v * k, Y = v => 30 + v * k;
    const svg = `<svg width="${flr.w * FOUND * k + 70}" height="${flr.d * FOUND * k + 50}">${floorSVG(P0, FA, DK, fi, X, Y, k)}${
      P0.lifts.filter(l => Math.min(l.from, l.to) <= fi && fi <= Math.max(l.from, l.to)).map(l => `<g class="fl-lift"><rect x="${X(l.at[0]) - 6}" y="${Y(l.at[1]) - 6}" width="12" height="12" rx="3"/><text x="${X(l.at[0])}" y="${Y(l.at[1]) + 4}" text-anchor="middle">${fi === l.from ? (l.to > l.from ? '↑' : '↓') : fi === l.to ? '•' : '⇅'}</text></g>`).join('')}</svg>`;
    const bs = [...P0.sh].filter(([b]) => b.floor === fi), pp = partsOf(P0, fi);
    const steps = [];
    steps.push(['Foundations', [box(`${flr.w} × ${flr.d} foundations (${flr.w * flr.d})`)]]);
    steps.push(['Machines', bs.map(([b, s]) => box(`<b>${esc(rname(s.f))}</b>: ${b.count} × ${esc(s.f.machine.replace(/_/g, ' '))}, ${s.rows} row${s.rows > 1 ? 's' : ''} of ${s.cols}, at ${Math.round(b.x)}, ${Math.round(b.y)} m${b.rot ? `, turned ${b.rot * 90}°` : ''}${dedTxt(b)}`))]);
    steps.push(['Splits and manifolds', bs.flatMap(([b, s]) => [
      ...(s.bal ? s.balIns.map(it => box(`${esc(rname(s.f))} — ${esc(itemName(it))}: split ${sizesTxt(s.sizes).replace(/×/g, ' groups of ')}: ${s.bal.ways.map(v => '1→' + v).join(', then ')} (${s.bal.splitters} ${FLUIDS.has(it) ? 'junctions' : 'splitters'}${s.bal.loop ? `, a ${FLUIDS.has(it) ? 'junction' : 'merger'} looping ${s.bal.loop} back` : ''}), along the ${FLUIDS.has(it) ? 'pipe' : 'lane'}`)) : []),
      box(`${esc(rname(s.f))}: a splitter before each machine but each group's last, a merger after each on the way out${s.ins.concat(s.outs).some(it => FLUIDS.has(it)) ? ' (on a pipe, a junction for each)' : ''}${b.sushi ? `; ${sorters(s.ins.filter(it => !FLUIDS.has(it)).length)} Smart Splitter${sorters(s.ins.filter(it => !FLUIDS.has(it)).length) > 1 ? 's' : ''} sorting the sushi belt (an item an output), a Smart Splitter (overflow → sink) ending each lane` : ''}`),
      // a dedicated line merged with a shared one: a priority merger, so the dedicated line is used up first
      ...(FA.prio || []).filter(x => x.b === b).map(x => box(`${esc(rname(s.f))} — ${esc(itemName(x.item))}: a <b>priority merger</b>, ${esc(x.first)} into its priority input — used up first, never held back by ${esc(x.rest)}`)),
      // between blocks: a load balancer, or a chain of Smart Splitters, overflow on
      ...(FA.dist || []).filter(x => x.b === b).map(x => box(`${esc(rname(s.f))} — ${esc(itemName(x.item))} out to ${x.to.length} blocks: ${x.kind === 'balance'
        ? `a <b>load balancer</b>, 1→${x.k}${balancer(x.k).loop ? ` (${balancer(x.k).ways.map(v => '1→' + v).join(', ')}, ${balancer(x.k).loop} spare output${balancer(x.k).loop > 1 ? 's' : ''} merged back in)` : ` (${balancer(x.k).ways.map(v => '1→' + v).join(', then ')})`}: ${x.to.map((o, j) => `${x.n[j]} output${x.n[j] > 1 ? 's' : ''} merged to ${esc(rname(lineOf(o.line)))}`).join(', ')} — each exactly its share`
        : x.kind === 'valve' ? `pipe junctions, ${x.to.map((o, j) => x.valves[j] != null ? `a <b>valve</b> on the branch to ${esc(rname(lineOf(o.line)))} set to ${num(x.valves[j])} m³/min` : null).filter(Boolean).join(', ')}; the rest to ${x.to.filter((_, j) => x.valves[j] == null).map(o => esc(rname(lineOf(o.line)))).join('')}`
        : x.kind === 'limit' ? `plain splitters, ${x.to.map((o, j) => x.tiers[j] ? `${esc(rname(lineOf(o.line)))} on a ${x.tiers[j].replace('Mk', 'Mk.')} belt (it takes no more than that carries)` : null).filter(Boolean).join(', ')}, the rest split evenly to ${x.to.filter((_, j) => !x.tiers[j]).map(o => esc(rname(lineOf(o.line)))).join(' and ')}`
        : `<b>Smart Splitters</b> in a chain — ${x.to.map(o => esc(rname(lineOf(o.line)))).join(', then its overflow to ')}`}`)),
      // a block's output partly leaving the factory: a Smart Splitter, its overflow out
      ...(FA.over || []).filter(x => x.b === b).map(x => box(`${esc(rname(s.f))} — ${esc(itemName(x.item))}: a <b>Smart Splitter</b> on the way out — to the blocks here first, its overflow out of the factory`)),
      // mixed clocks: the fastest first along the lane and the pipe — they fill first, the rest goes on
      ...(new Set(clocksOf(b).map(v => v.toFixed(4))).size > 1 ? [box(`${esc(rname(s.f))}: the fastest machines first along the lane and the pipe, ahead of any split (${[...clocksOf(b).reduce((m, v) => m.set(v.toFixed(4), (m.get(v.toFixed(4)) || 0) + 1), new Map())].map(([v, n]) => `${n} at ${num(Math.round(+v * s.clock * 10) / 10)}%`).join(', then ')})`)] : []),
      ...s.loops.map(x => box(`${esc(rname(s.f))} — ${esc(itemName(x.item))}: out of each row's end and straight back into its own input pipe there, ${num(Math.round(x.m))} m a row`))])]);
    const belts = Object.entries(pp.rows).filter(([key]) => key.startsWith('belt:') || key.startsWith('pipe:')).sort((a, b) => a[0].localeCompare(b[0])).map(([key, r]) => box(`${pn(key)}: ${num(r.n)} m`));
    const F = P0.floors[fi], j = F.junctions.filter(x => !FLUIDS.has(x.key));
    const jm = j.filter(x => x.kind === 'merge').length, js = j.length - jm, pl = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
    if (j.length) belts.push(box(`${[jm && pl(jm, 'merger'), js && pl(js, 'splitter')].filter(Boolean).join(' and ')} where belts join and part`));
    if (F.crossings.length) belts.push(box(`${F.crossings.length} overpass${F.crossings.length > 1 ? 'es' : ''}: the smaller belt up 4 m and down again`));
    steps.push(['Belts and pipes', belts]);
    const ups = P0.lifts.filter(l => l.from === fi).map(l => box(`${esc([...l.items].map(itemName).join(' + '))}: ${l.cr.label.replace('belt', 'lift')} ${l.to > l.from ? 'up' : 'down'} to floor ${l.to + 1}, ${num(Math.round(l.rise))} m, at ${Math.round(l.at[0])}, ${Math.round(l.at[1])} m${l.pumps ? ` — ${l.pumps} pump${l.pumps > 1 ? 's' : ''} on its riser` : ''}`));
    if (ups.length) steps.push(['Up and down', ups]);
    const dk = DK.filter(d => d.floor === fi).map(d => box(`${esc(itemName(d.item))} ${d.side === 'in' ? 'comes in' : 'goes out'} at the ${{ l: 'left', r: 'right', t: 'top', b: 'bottom' }[d.e]} edge, ${num(d.rate)}/min: ${station(d).label}`));
    if (dk.length) steps.push(['Docks', dk]);
    const mats = Object.entries(pp.materials).sort((a, b) => b[1] - a[1]).map(([it, a]) => `${esc(itemName(it))} ${num(a)}`).join(' · ');
    return `<section><h3>Floor ${fi + 1} <small>${flr.w} × ${flr.d} foundations${P0.heights[fi] ? `, ${Math.round(P0.fh(fi))} m tall` : ''}</small></h3>${svg}
      ${steps.filter(([, li]) => li.length).map(([h, li], i) => `<h4>${i + 1}. ${h}</h4><ul>${li.join('')}</ul>`).join('')}
      <p class="mat"><b>Besides the machines, this floor takes:</b> ${mats || '—'}</p></section>`;
  });
  // what it all takes: the machines, the miners, and every floor's belts, pipes, splitters…
  const mats = { ...(RESULT.build_cost || {}) }, add = o => Object.entries(o || {}).forEach(([k, v]) => { mats[k] = (mats[k] || 0) + v; });
  Object.values(RESULT.extractor_build || {}).forEach(e => add(e.cost));
  add(partsOf(P0).materials);
  // what your save has of its machines
  const got = BUILT.p?.factories?.[BUILT.key]?.lines, need = lines().reduce((a, f) => a + f.machines_final, 0);
  const have = got ? lines().reduce((a, f) => a + Math.min(f.machines_final, got[f.recipe_key]?.[1] || 0), 0) : 0;
  const html = `<h2>${esc(SC.name || 'Factory')}</h2><p>${L.floors.length} floor${L.floors.length > 1 ? 's' : ''}, from the ground up. From empty, every machine is at 100% after ${secs(FA.t)}.${
    got ? ` Your save has <b>${have} of its ${need} machines</b>.` : ''}</p>
    <p class="mat"><b>It takes:</b> ${matsTxt(mats)}</p>${pre}${floors.join('')}`;
  return { html, mats };
}
const matsTxt = m => Object.entries(m).filter(([, a]) => a > 0).sort((a, b) => b[1] - a[1]).map(([it, a]) => `${esc(itemName(it))} ${num(a)}`).join(' · ') || '—';
// Another saved factory, for a moment, in place of the open one: its plan, its floors (laid out
// for it if it has none yet — not saved), its routed lengths
function asFactory(d, fn) {
  const keep = { name: SC.name, floor_layout: SC.floor_layout, from_factories: SC.from_factories, resource_nodes: SC.resource_nodes },
        res = RESULT, key = BUILT.key, dist = new Map(DIST);
  try {
    Object.assign(SC, { name: d.name, floor_layout: d.floor_layout ? structuredClone(d.floor_layout) : null, from_factories: d.from_factories || [], resource_nodes: d.resource_nodes ?? null });
    setResult(d.result); BUILT.key = d.key; DIST.clear(); GRIDS.clear();
    if (!layout().blocks.length) autoLay();
    return fn();
  } finally {
    Object.assign(SC, keep); setResult(res); BUILT.key = key; DIST.clear(); dist.forEach((v, k) => DIST.set(k, v)); GRIDS.clear();
  }
}
// The guide to all the work: every saved factory, those that feed others first
async function guideHTML() {
  const list = await fetch('/api/scenarios').then(r => r.json()).catch(() => []);
  const others = await Promise.all((Array.isArray(list) ? list : []).filter(x => x.key && x.key !== BUILT.key).map(x => fetchScenario(x.key)
    .then(d => ({ key: x.key, name: d.name || x.name, floor_layout: d.floor_layout, from_factories: d.from_factories, resource_nodes: d.resource_nodes,
                  result: (d._last_solve || d._stale_solve)?.result })).catch(() => null)));
  const all = [...(RESULT?.flows?.length ? [{ key: BUILT.key, name: SC.name, floor_layout: SC.floor_layout, from_factories: SC.from_factories, resource_nodes: SC.resource_nodes, result: RESULT, self: true }] : []),
               ...others.filter(Boolean)];
  // suppliers first: a factory after those it brings things in from
  const byName = new Map(all.map(f => [f.key, f]).concat(all.map(f => [f.name, f]))), seen = new Set(), order = [];
  const visit = f => { if (seen.has(f)) return; seen.add(f); (f.from_factories || []).forEach(x => byName.get(x.factory) && visit(byName.get(x.factory))); order.push(f); };
  all.forEach(visit);
  const sections = order.map(f => (f.self && layout().blocks.length ? guideSection() : f.result?.flows?.length ? asFactory(f, guideSection)
    : { html: `<h2>${esc(f.name)}</h2><p>Not solved yet: open it once and it solves, then it's in here.</p>`, mats: {} }));
  // the power grid's geothermal generators: work too
  const grid = ((await fetch('/api/build-list').then(r => r.json()).catch(() => ({}))).factories || []).find(f => f.key === '@grid');
  if (grid) sections.push({ html: `<h2>Power grid</h2><ul>${Object.entries(grid.extractors).map(([m, n]) => `<li><span class="ck"></span><span>${n} × ${esc(m.replace(/_/g, ' '))}</span></li>`).join('')}</ul>
    <p class="mat"><b>It takes:</b> ${matsTxt(grid.materials)}</p>`, mats: grid.materials });
  const parts = sections.map(x => `<section class="fac">${x.html}</section>`);
  // all of it, against what your save's storage holds
  const total = {};
  sections.forEach(x => Object.entries(x.mats).forEach(([k, v]) => { total[k] = (total[k] || 0) + v; }));
  const stock = BUILT.p?.stock;
  const totalHTML = `<h3>All of it takes</h3><table class="tot"><tr><th>Material</th><th>Needed</th>${stock ? '<th>In storage</th><th></th>' : ''}</tr>${
    Object.entries(total).filter(([, a]) => a > 0).sort((a, b) => b[1] - a[1]).map(([it, a]) => {
      const h = stock?.[it] || 0, short = Math.max(0, a - h);
      return `<tr><td>${esc(itemName(it))}</td><td>${num(a)}</td>${stock ? `<td>${num(h)}</td><td>${short ? `${num(short)} short` : '✓'}</td>` : ''}</tr>`;
    }).join('')}</table>${stock ? `<p class="n-hint">Storage from ${esc(BUILT.p.file || 'your save')}.</p>` : ''}`;
  const css = [...document.querySelectorAll('style')].map(x => x.textContent).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Build guide</title>
    <style>${css}
    body.guide { background: #fff; color: #111; font: 13px system-ui, sans-serif; padding: 18px; max-width: 900px; margin: auto; overflow: auto; height: auto; }
    .guide h1 { font-size: 20px; margin: 0 0 4px } .guide h2 { margin: 34px 0 6px; font-size: 19px; border-bottom: 2px solid #111 } .guide h3 { margin: 22px 0 8px; font-size: 16px }
    .guide h3 small { color: #666; font-weight: 400; font-size: 12px } .guide h4 { font-size: 13.5px; margin: 12px 0 4px } .guide .fac { break-before: page } .guide .fac:first-of-type { break-before: auto } .guide ul { list-style: none; padding: 0; margin: 0 }
    .guide li { padding: 3px 0; display: flex; gap: 8px; align-items: baseline } .guide .ck { flex: none; width: 11px; height: 11px; border: 1.5px solid #555; border-radius: 2px; display: inline-block }
    .guide svg { background: #0c0e13; border-radius: 6px; max-width: 100% } .guide .mat { color: #333 } .guide .tot { border-collapse: collapse; margin: 4px 0 8px } .guide .tot td, .guide .tot th { padding: 2px 14px 2px 0; text-align: right } .guide .tot td:first-child, .guide .tot th:first-child { text-align: left } .guide section { break-inside: avoid-page }
    .guide .fl-bt, .guide .fl-flab { display: none } .guide .fl-floor.cur { stroke: #2a2f3a; stroke-width: 1 } @media print { .guide .noprint { display: none } }
    </style></head><body class="guide"><h1>Build guide</h1>
    <p>All the work: ${order.length} factor${order.length > 1 ? 'ies' : 'y'}, each after those that feed it; tick as you go.
    <button class="noprint" onclick="print()">Print</button></p>${totalHTML}${parts.join('')}</body></html>`;
}
export async function openGuide() {
  const w = window.open('', '_blank');
  if (!w) { alert('Let this page open a window for the guide.'); return; }
  w.document.write('<p style="font:14px system-ui">Putting the guide together…</p>');
  const html = await guideHTML();
  w.document.open(); w.document.write(html); w.document.close();
}

// ── The window ──
// Tidy, saying on its button how far it's got
async function runTidy() {
  const bt = $('fl-tidy');
  if (bt.disabled) return;
  bt.disabled = true; bt.textContent = 'Tidying…';
  await tick();
  try { await tidy((i, n) => { bt.textContent = `Tidying… ${Math.round(i / n * 100)}%`; }); SEL = null; fit(); changed(); } finally { bt.disabled = false; bt.textContent = 'Tidy'; }
}
export function openFloors() {
  let m = $('fl-modal');
  if (!m) {
    m = document.createElement('div');
    m.id = 'fl-modal';
    m.className = 'far';
    m.innerHTML = `<div class="far-box fl-box">
      <div class="wmh"><h3>Floor planner <span class="n-hint" id="fl-sum" style="font-weight:400"></span></h3><button class="wmc" id="fl-x">&times;</button></div>
      <div class="fl-main">
        <div class="fl-side"><div class="n-sent-t">Lines — drag one onto the floor</div><div id="fl-lines"></div><div id="fl-insp"></div></div>
        <div class="fl-work">
          <div class="fl-bar"><div class="seg" id="fl-tabs"></div><button class="bsm" id="fl-add" title="Another floor on top">+ Floor</button>
            <span class="fl-size">Size <input type="number" id="fl-w" min="1" step="1"/> × <input type="number" id="fl-d" min="1" step="1"/> foundations</span>
            <label class="fl-size" title="This floor opens to the outside: trains and trucks can come to its edges, so what comes in or goes out can dock here"><input type="checkbox" id="fl-out"/> Outside edges</label>
            <span class="fl-size" title="How long a manifold may take to bring every machine to 100% from empty (each machine takes a full stack into its input slot before items pass it by). Each block splits its feed by itself to make it">Fill within <input type="number" id="fl-lim" min="0" step="5" placeholder="any"/> s</span>
            <button class="bsm" id="fl-auto" title="Place what isn't placed yet: line by line, row after row, a floor after another">Auto-lay the rest</button>
            <button class="bsm act" id="fl-tidy" title="Lay everything out again: a few ways tried, the one with the least belt, crossings, lifts and floors kept (undo puts it back)">Tidy</button>
            <button class="bsm" id="fl-save" title="Lay it out as your save has it: each height a floor, each line's machines a block where they stand, pinned — Tidy then puts what's still to build round them">From your save</button>
            <button class="bsm" id="fl-guide" title="The build guide to all the work: every factory, suppliers first — mining, what comes in, and floor by floor what to build, with its parts">Build guide</button>
            <button class="bsm" id="fl-clear" title="Take everything off every floor">Clear</button></div>
          <div class="fl-view" id="fl-view"><svg id="fl-svg"></svg><div class="mp-tip" id="fl-tip"></div></div>
        </div>
      </div></div>`;
    document.body.appendChild(m);
    wire(m);
  }
  document.querySelectorAll('.far.show').forEach(f => f.classList.remove('show'));
  m.classList.add('show');
  layout();
  CUR = Math.min(CUR, layout().floors.length - 1);
  fit();
  draw();
  fetch('/api/blackboard').then(r => r.json()).then(d => { BOARD = d; draw(); }).catch(() => {});   // its routes: how docks are served
}
// zoom so every floor fits the width it has (not below 2 px a metre: past that, it scrolls)
function fit() {
  const L = layout(), O = offsets(), tot = O[O.length - 1] + L.floors[L.floors.length - 1].w * FOUND;
  const vw = ($('fl-view')?.clientWidth || 1000) - 2 * PADX - 50;
  K = Math.max(2, Math.min(6, vw / tot));
}
const close = () => $('fl-modal')?.classList.remove('show');
let P = null;                         // the plan last drawn (for the tips)

// One floor's drawing: its grid, blocks, belts, junctions, crossings and docks (the lifts and their
// links are drawn over all floors); X, Y place a floor metre, K px a metre
function floorSVG(P, FA, DK, fi, X, Y, K) {
  let g = '';
const pt = p => `${X(p[0])},${Y(p[1])}`, L = P.L, flr = L.floors[fi];
  const Wm = flr.w * FOUND, Dm = flr.d * FOUND, F = P.floors[fi];
  g += `<rect class="fl-floor ${fi === CUR ? 'cur' : ''}" data-f="${fi}" x="${X(0)}" y="${Y(0)}" width="${Wm * K}" height="${Dm * K}"/>
    <text class="fl-flab ${fi === CUR ? 'cur' : ''}" data-f="${fi}" x="${X(0)}" y="${Y(0) - 20}">Floor ${fi + 1} · ${flr.w} × ${flr.d}${P.heights[fi] ? ` · ${Math.round(P.fh(fi))} m tall` : ''}</text>`;
  for (let x = 0; x <= Wm + 1e-6; x += FOUND) g += `<line class="fl-g" x1="${X(x)}" y1="${Y(0)}" x2="${X(x)}" y2="${Y(Dm)}"/>`;
  for (let y = 0; y <= Dm + 1e-6; y += FOUND) g += `<line class="fl-g" x1="${X(0)}" y1="${Y(y)}" x2="${X(Wm)}" y2="${Y(y)}"/>`;
  // blocks: lanes, feeders, collectors, machines and their ports, the early split
  L.blocks.forEach((b, bi) => {
    if (b.floor !== fi) return;
    const s = P.sh.get(b);
    if (!s) {
      g += `<g class="fl-b gone" data-b="${bi}"><rect x="${X(b.x)}" y="${Y(b.y)}" width="${8 * K}" height="${8 * K}"/><text x="${X(b.x) + 4}" y="${Y(b.y) + 14}">not in the plan</text></g>`;
      return;
    }
    const c = mCol(s.f.machine), bad = P.bad.has(b), N = s.f.machines_final;
    const mainOut = s.outs[0], perOut = mainOut ? s.f.outputs[mainOut] / N : 0;
    const up = FA.done.get(b);
    const ic = it => itemColor(it, FLUIDS.has(it));
    g += `<g class="fl-b ${bad ? 'bad' : ''} ${SEL === b ? 'sel' : ''}" data-b="${bi}">
      <rect class="fl-bb" x="${X(s.box[0])}" y="${Y(s.box[1])}" width="${s.box[2] * K}" height="${s.box[3] * K}"/>
      ${[...s.lanes, ...s.feeders, ...s.collectors].map(l => `<rect class="fl-lane" x="${X(l.r[0])}" y="${Y(l.r[1])}" width="${l.r[2] * K}" height="${l.r[3] * K}" style="fill:${ic(l.item)}66"/>`).join('')}
      ${s.stubs.map(t => `<line class="fl-stub" x1="${X(t.a[0])}" y1="${Y(t.a[1])}" x2="${X(t.b[0])}" y2="${Y(t.b[1])}" style="stroke:${ic(t.item)}"/>`).join('')}
      ${s.machines.map(mc => `<rect x="${X(mc.r[0])}" y="${Y(mc.r[1])}" width="${mc.r[2] * K}" height="${mc.r[3] * K}" rx="2" style="fill:${c}33;stroke:${c}"/>${
        mc.r[2] * K > 30 && mc.r[3] * K > 16 ? `<text class="fl-mr" x="${X(mc.r[0] + mc.r[2] / 2)}" y="${Y(mc.r[1] + mc.r[3] / 2) + 3}" text-anchor="middle">${num(perOut * (s.w[mc.i] ?? 1))}/m${Math.abs((s.w[mc.i] ?? 1) * s.clock - 100) > 0.05 ? ` ${num(Math.round((s.w[mc.i] ?? 1) * s.clock * 10) / 10)}%` : ''}</text>` : ''}`).join('')}
      ${s.balancers.map(x => `<rect class="fl-bal" x="${X(x.r[0])}" y="${Y(x.r[1])}" width="${x.r[2] * K}" height="${x.r[3] * K}" rx="2" style="stroke:${ic(x.item)}"><title>${esc(itemName(x.item))} balancer: ${s.bal.ways.map(v => '1→' + v).join(', ')}${s.bal.loop ? `, ${s.bal.loop} looped back by a merger` : ''} — ${s.sizes.length} exact shares</title></rect>`).join('')}
      ${s.feeds.map(x => `<polyline class="fl-feed" points="${x.pts.map(pt).join(' ')}" style="stroke:${ic(x.item)}"><title>${x.loop ? 'The loop: back to the merger at the start' : 'Overhead, from the splitter before it'}</title></polyline>`).join('')}
      ${s.splitters.map(sp => `<rect class="fl-split" x="${X(sp.at[0]) - 4}" y="${Y(sp.at[1]) - 4}" width="8" height="8" transform="rotate(45 ${X(sp.at[0])} ${Y(sp.at[1])})"><title>A splitter of the early split: 1→${sp.ways}</title></rect>`).join('')}
      <text class="fl-bt" x="${X(s.box[0]) + 4}" y="${Y(s.box[1]) - 4}">${fitLabel(s.box[2] * K, `${b.pin ? '📌 ' : ''}${rname(s.f)} · ${b.count} × ${MABBR[s.f.machine] || s.f.machine}${
        s.sizes.length > 1 ? ` · split ${sizesTxt(s.sizes)}` : ''}${b.sushi ? ' · sushi in' : ''}${up != null ? ` · 100% at ${secs(up)}` : ''}`)}<title>${esc(rname(s.f))}</title></text></g>`;
  });
  // belts: shared runs, as wide as how many belts they take; mergers and splitters where they join and part
  F.ends.forEach(e => { g += `<line class="fl-end" data-k="${esc(e.key)}" x1="${X(e.pts[0][0])}" y1="${Y(e.pts[0][1])}" x2="${X(e.pts[1][0])}" y2="${Y(e.pts[1][1])}" style="stroke:${col(e.key, e.item)}"/>`; });
  F.runs.forEach((r, i) => {
    g += `<polyline class="fl-r ${r.key.startsWith('sushi:') ? 'sushi' : ''}" data-r="${fi}:${i}" data-k="${esc(r.key)}" points="${r.pts.map(pt).join(' ')}"
      style="stroke:${col(r.key, [...r.items][0])};stroke-width:${Math.min(7, 1.5 + 1.2 * r.cr.n)}px${r.cr.over ? ';stroke-dasharray:6 3' : ''}"/>`;
  });
  F.junctions.forEach(j => { g += `<circle class="fl-j ${j.kind}" cx="${X(j.at[0])}" cy="${Y(j.at[1])}" r="4"><title>${j.kind === 'merge' ? 'A merger: belts of it join here' : 'A splitter: it parts here'}</title></circle>`; });
  F.crossings.forEach(c => { g += `<path class="fl-x" d="M${X(c[0]) - 3} ${Y(c[1]) - 3}L${X(c[0]) + 3} ${Y(c[1]) + 3}M${X(c[0]) + 3} ${Y(c[1]) - 3}L${X(c[0]) - 3} ${Y(c[1]) + 3}"><title>Two belts cross: the smaller goes over — an overpass, two 4 m lifts (in the parts)</title></path>`; });
  // points you've dragged a belt through: double-click one to let it go
  Object.entries(L.via || {}).forEach(([k, v]) => { if (v.floor === fi) g += `<circle class="fl-via" data-via="${esc(k)}" cx="${X(v.at[0])}" cy="${Y(v.at[1])}" r="5"><title>Your belt goes through here — double-click to let the planner route it</title></circle>`; });
  // docks on this floor's edges: what comes in, what goes out
  DK.filter(d => d.floor === fi).forEach(d => {
    const w = 30, h = 14, x = X(d.at[0]), y = Y(d.at[1]);
    const [rx, ry] = d.e === 'l' ? [x - w - 2, y - h / 2] : d.e === 'r' ? [x + 2, y - h / 2] : d.e === 't' ? [x - w / 2, y - h - 2] : [x - w / 2, y + 2];
    const short = itemName(d.item).split(/\s+/).map(v => v[0]).join('').slice(0, 3);
    // its station, just outside the edge: the station and its platforms along it
    const st = station(d), along = st.blocks.reduce((a, s2) => a + s2[0], 0), deep = Math.max(0, ...st.blocks.map(s2 => s2[1]));
    if (st.blocks.length) {
      const horiz = d.e === 't' || d.e === 'b', a0 = d.along - along / 2;
      const [sx, sy, sw, sh2] = horiz ? [X(a0), d.e === 't' ? Y(0) - deep * K - h - 4 : Y(d.at[1]) + h + 4, along * K, deep * K]
        : [d.e === 'l' ? X(0) - deep * K - w - 4 : X(d.at[0]) + w + 4, Y(a0), deep * K, along * K];
      g += `<g class="fl-station"><rect x="${sx}" y="${sy}" width="${sw}" height="${sh2}" rx="2"/><text x="${sx + sw / 2}" y="${sy + sh2 / 2 + 4}" text-anchor="middle">${st.kind === 'train' ? '🚂' : '🚚'}</text><title>${esc(itemName(d.item))}: ${st.label}</title></g>`;
    }
    g += `<g class="fl-dock ${d.side}" data-dock="${d.side}:${esc(d.item)}"><rect x="${rx}" y="${ry}" width="${w}" height="${h}" rx="3" style="stroke:${col(d.item, d.item)}"/>
      <text x="${rx + w / 2}" y="${ry + 10.5}" text-anchor="middle">${d.side === 'in' ? '→' : '←'}${esc(short)}</text>
      <title>${esc(itemName(d.item))} ${d.side === 'in' ? 'comes in' : 'goes out'} here, ${num(d.rate)}/min — ${station(d).label}. Click: belt, truck or train</title></g>`;
  });
  return g;
}

const col = (key, it) => (key.startsWith('sushi:') ? '#e5e7eb' : itemColor(it, FLUIDS.has(it)));
// Picked out: a block's (what it takes and makes) or one item's belts, pipes and lifts, and the blocks at their
// ends; the rest dimmed. With nothing picked, the links from floor to floor stay faint
function focus() {
  const svg = $('fl-svg');
  if (!svg) return;
  const L = layout(), f = SEL && lineOf(SEL.line);
  const ks = FOCUS ? new Set([FOCUS]) : f ? new Set([...Object.keys(f.inputs || {}), ...Object.keys(f.outputs || {}), `sushi:${SEL.id}`]) : null;
  svg.classList.toggle('focus', !!ks);
  if (!ks) return;
  const items = new Set([...ks].filter(k => !k.startsWith('sushi:')));
  svg.querySelectorAll('[data-k]').forEach(el => el.classList.toggle('on', ks.has(el.dataset.k) || (!FOCUS && el.dataset.k === `sushi:${SEL.id}`)));
  svg.querySelectorAll('.fl-b[data-b]').forEach(el => {
    const b = L.blocks[+el.dataset.b], g = b && lineOf(b.line);
    el.classList.toggle('on', b === SEL || !!g && [...Object.keys(g.inputs || {}), ...Object.keys(g.outputs || {})].some(it => items.has(it)));
  });
}
function draw() {
  const m = $('fl-modal');
  if (!m?.classList.contains('show')) return;
  if (!lines().length) { $('fl-lines').innerHTML = '<p class="n-hint">Solve first: the plan\'s lines are what you place.</p>'; $('fl-svg').innerHTML = ''; return; }
  margins();
  P = plan({ route: !DRAG });
  if (!DRAG && factory() !== P.FA) P = plan();   // the routes changed how long items take: the splits again, once
  const L = P.L, FA = P.FA;
  CUR = Math.min(CUR, L.floors.length - 1);
  const fl = L.floors[CUR];
  $('fl-lines').innerHTML = lines().map(f => {
    const c = mCol(f.machine), p = placed(f.recipe_key), n = f.machines_final;
    return `<div class="fl-line ${p >= n ? 'done' : ''}" draggable="true" data-line="${esc(f.recipe_key)}">
      <span class="rl-m" style="background:${c}22;color:${c};border:1px solid ${c}44">${MABBR[f.machine] || f.machine}</span>
      <span class="fl-ln">${esc(rname(f))}</span><b class="${p > n ? 'n-warn' : ''}">${p}/${n}</b></div>`;
  }).join('') + (L.blocks.some(b => !lineOf(b.line)) ? '<p class="n-warn">Some blocks are of lines this plan no longer runs — red, Remove them.</p>' : '');
  $('fl-tabs').innerHTML = L.floors.map((_, i) => `<button type="button" data-f="${i}" class="${i === CUR ? 'on' : ''}">Floor ${i + 1}</button>`).join('');
  $('fl-w').value = fl.w; $('fl-d').value = fl.d;
  if (document.activeElement !== $('fl-lim')) $('fl-lim').value = L.fill_limit || '';
  // every floor in one drawing, side by side: floor 1 on the left; a lift is a link from floor to floor
  const OFF = offsets(), pad = PADX, DK = [...new Set(links().map(n => n.dock).filter(Boolean))];
  $('fl-out').checked = outsideFloors(L).includes(CUR);
  let g = '', arcs = '';
  L.floors.forEach((flr, fi) => { g += floorSVG(P, FA, DK, fi, v => pad + (OFF[fi] + v) * K, v => TOP + v * K, K); });
  // lifts: a mark on each floor they pass (where they stand is the same spot on every floor), and a
  // link over the top from where they leave to where they arrive
  const at = (fi, p) => [pad + (OFF[fi] + p[0]) * K, TOP + p[1] * K];
  P.lifts.forEach((l, li) => {
    const lo = Math.min(l.from, l.to), hi = Math.max(l.from, l.to), up = l.to > l.from, c = col(l.key, [...l.items][0]);
    const [x1, y1] = at(l.from, l.at), [x2, y2] = at(l.to, l.at), top = TOP - 22 - (li % 4) * 6;
    arcs += `<path class="fl-link" data-l="${li}" data-k="${esc(l.key)}" d="M${x1} ${y1 - 7}C${x1} ${top} ${x2} ${top} ${x2} ${y2 - 7}" style="stroke:${c}"/>`;
    for (let fi = lo; fi <= hi; fi++) {
      const [x, y] = at(fi, l.at), through = fi !== l.from && fi !== l.to;
      g += `<g class="fl-lift ${through ? 'through' : ''}" data-l="${li}" data-k="${esc(l.key)}"><rect x="${x - 7}" y="${y - 7}" width="14" height="14" rx="3"/>
        <text x="${x}" y="${y + 4}" text-anchor="middle">${through ? '⇅' : (fi === l.from) === up ? '↑' : '↓'}</text></g>`;
    }
  });
  const svg = $('fl-svg'), tot = OFF[OFF.length - 1] + L.floors[L.floors.length - 1].w * FOUND, deep = Math.max(...L.floors.map(f => f.d * FOUND));
  svg.setAttribute('width', 2 * pad + tot * K + 40); svg.setAttribute('height', TOP + deep * K + 30 + 14 * K);
  svg.innerHTML = g + arcs;
  focus();
  // the summary
  const H = P.heights.reduce((a, h) => a + (h ? h + BELT_LAYER : BELT_LAYER), 0) - BELT_LAYER;
  const missing = lines().reduce((a, f) => a + Math.max(0, f.machines_final - placed(f.recipe_key)), 0);
  const extra = lines().reduce((a, f) => a + Math.max(0, placed(f.recipe_key) - f.machines_final), 0);   // added for exact splits
  const metres = P.floors.reduce((a, x) => a + x.metres, 0), crossings = P.floors.reduce((a, x) => a + x.crossings.length, 0);
  const splits = L.blocks.filter(b => lineOf(b.line) && split(b).sizes.length > 1).length;
  const flMW = P.parts.mw, pumps = P.risers.reduce((a, l) => a + l.pumps, 0);
  // keep what it takes with the factory: the build sheet and What's left count it
  const parts = { materials: P.parts.materials, mw: Math.round(flMW * 10) / 10,
                  rows: Object.fromEntries(Object.entries(P.parts.rows).map(([k, r]) => [k, { n: r.n, cost: r.cost }])) };
  if (!DRAG && JSON.stringify(parts) !== JSON.stringify(L.parts || null)) { L.parts = parts; document.dispatchEvent(new Event('layout-changed')); }
  $('fl-sum').innerHTML = `— ${L.floors.length} floor${L.floors.length > 1 ? 's' : ''}, ${L.floors.reduce((a, f) => a + f.w * f.d, 0)} foundations,
    about ${Math.round(Math.max(0, H))} m tall · ${Math.round(metres)} m of belt, ${P.lifts.length} lift${P.lifts.length === 1 ? '' : 's'}
    ${crossings ? `· ${crossings} crossing${crossings > 1 ? 's' : ''}` : ''}${pumps ? ` · ${pumps} pump${pumps > 1 ? 's' : ''}` : ''} · ${num(Math.round(flMW))} MW
    · from empty, ${isFinite(FA.t) ? 'all at 100% after' : `<span class="n-warn">never all at 100%:</span> ${esc([...FA.done].filter(([, d]) => !isFinite(d)).map(([b]) => rname(lineOf(b.line))).filter((v, i, a) => a.indexOf(v) === i).slice(0, 3).join(', '))} stay short —`} <b class="${FA.fastest ? 'n-warn' : ''}">${isFinite(FA.t) ? secs(FA.t) : ''}</b>${
      FA.seeds?.length ? ` (its ${FA.seeds.map(x => `${esc(itemName(x.item))} loop primed with ${num(x.n)}`).join(', ')})` : ''}${
      FA.loads?.length ? ` · <span title="${esc(FA.loads.map(x => `${rname(lineOf(x.b.line))}: ${Object.entries(x.items).map(([it, n]) => `${num(n)} ${itemName(it)}`).join(', ')}`).join('; '))}">${FA.loads.length} slow line${FA.loads.length > 1 ? 's' : ''} loaded by hand</span>` : ''}${FA.fastest ? ' — as soon as it can be: every block on its finest split' : ''}${splits ? ` (${splits} block${splits > 1 ? 's' : ''} split early)` : ''}
    ${missing ? `· <span class="n-warn">${missing} machine${missing > 1 ? 's' : ''} not placed</span>` : ''}${extra ? ` · ${extra} machine${extra > 1 ? 's' : ''} more than the plan, so every split between lines is exact` : ''}${(r => (r ? ` · <span class="n-warn">${L.floors.length} floors of ${fl.w} × ${fl.d}</span> <button class="bsm act" id="fl-roomy" data-s="${r.S}" title="Every floor ${r.S} × ${r.S} foundations, laid out again (undo puts it back)">${r.S} × ${r.S} holds it on ${r.floors}</button>` : ''))(DRAG ? null : roomier())}${P.bad.size ? ` · <span class="n-warn">${P.bad.size} block${P.bad.size > 1 ? 's' : ''} off the floor or overlapping</span>` : ''}`;
  inspector();
}

// Nothing picked: what the whole layout takes to build, besides the machines
const sorters = k => Math.max(1, Math.ceil((k - 1) / 2));
const PNAME = { Conveyor_Splitter: 'Splitters', Conveyor_Merger: 'Mergers', Priority_Merger: 'Priority Mergers', Smart_Splitter: 'Smart Splitters', Programmable_Splitter: 'Programmable Splitters',
  Pipeline_Pump_Mk1: 'Pipeline Pumps Mk.1', Pipeline_Pump_Mk2: 'Pipeline Pumps Mk.2', Train_Station: 'Train Stations', Freight_Platform: 'Freight Platforms',
  Fluid_Freight_Platform: 'Fluid Freight Platforms', Truck_Station: 'Truck Stations', Foundation: 'Foundations (8 × 8 m)', Fluid_Buffer: 'Fluid Buffers', Pipeline_Junction_Cross: 'Pipeline Junctions', Valve: 'Valves' };
function partsHTML() {
  if (!P?.parts || !P.sh.size) return '';
  const L = layout(), { rows } = P.parts, done = L.done || {};
  // built: ticked, or (splitters, mergers, pumps…) counted in your save near this factory's machines
  const fromSave = BUILT.p && BUILT.key ? BUILT.p.factories?.[BUILT.key]?.parts_got || {} : {};
  const built = (k, r) => (done[k] ? r.n : Math.min(r.n, fromSave[k] || 0));
  const name = k => { const [kind, t] = k.split(':'); return t ? `${{ belt: 'Belt', lift: 'Lift', pipe: 'Pipe' }[kind]} ${t.replace('Mk', 'Mk.')}` : PNAME[k] || k.replace(/_/g, ' '); };
  const order = Object.keys(rows).sort((a, b) => (a.includes(':') ? 0 : 1) - (b.includes(':') ? 0 : 1) || a.localeCompare(b));
  const left = P.parts.cost((k, r) => r.n - built(k, r)), all = P.parts.materials;
  const anyBuilt = order.some(k => built(k, rows[k]) > 0);
  return `<div class="fl-mf"><b>To build, besides the machines</b> <span class="n-hint">— tick what's built${BUILT.p ? '; splitters, mergers and pumps your save has count by themselves' : ''}</span>
    ${order.map(k => { const r = rows[k], b = built(k, r);
      return `<label class="fl-rate fl-part ${b >= r.n ? 'done' : ''}"><input type="checkbox" data-done="${esc(k)}" ${done[k] ? 'checked' : ''}/>${esc(name(k))}
        <b>${b && b < r.n ? `${num(b)}/` : ''}${num(r.n)}</b>${r.unit ? ` ${r.unit}` : ''}${!done[k] && b ? ' <span class="n-hint">(save)</span>' : ''}</label>`; }).join('')}
    <div style="margin-top:5px"><b>${anyBuilt ? 'Still to get' : 'It takes'}</b>${anyBuilt ? ' <span class="n-hint">(of all of it)</span>' : ''}</div>
    ${Object.entries(all).sort((a, b) => b[1] - a[1]).map(([it, a]) => `<div class="fl-rate"><i class="bs-c" style="background:${itemColor(it, false)}"></i>${esc(itemName(it))} <b>${num(left[it] || 0)}</b>${anyBuilt ? ` <span class="n-hint">/ ${num(a)}</span>` : ''}</div>`).join('')}
    <div class="n-hint">On the build sheet with the machines, and in What's left everywhere.
      Costs: ${LOGISTICS.from_game ? `from ${esc(LOGISTICS.from_game)}` : 'the game data (1.0)'} · <a href="#" id="fl-docs">read them from your game…</a></div></div>`;
}

// The block picked: its machines and their rates, each manifold (how long to
// fill, how to split it), its belts out, sushi or dedicated — and the controls
function inspector() {
  const el = $('fl-insp'), L = layout();
  if (!SEL || !L.blocks.includes(SEL)) { el.innerHTML = partsHTML() + '<p class="n-hint" style="margin-top:8px">Click a block for its machines and manifolds; drag to move it. Ctrl + wheel: zoom.</p>'; return; }
  const f = lineOf(SEL.line);
  if (!f) {
    el.innerHTML = `<div class="n-sent-t" style="margin-top:12px">Not in the plan</div><button class="bsm dan" id="fl-del">Remove</button>`;
    $('fl-del').addEventListener('click', () => { L.blocks.splice(L.blocks.indexOf(SEL), 1); SEL = null; changed(); });
    return;
  }
  const s = shape(SEL), N = f.machines_final, n = SEL.count;
  const mixed = (f.layout || []).length > 1, even = evenable(f);
  const clock = SEL.clock ? `${num(SEL.clock)}% each <span class="n-hint">(dedicated${dedTxt(SEL).replace(/^, every machine at [^—]*— /, ': ')})</span>` : mixed && even ? `${num(Math.round(s.clock * 10) / 10)}% each <span class="n-hint" title="The plan has ${f.layout.map(g => `${g.count} × ${num(g.clock_pct)}%`).join(' + ')}: the same output at one even clock uses less power, and the splits share exactly">(evened)</span>`
    : f.layout?.length ? f.layout.map(g => `${g.count} × ${num(g.clock_pct)}%`).join(' + ') + (mixed ? ' <span class="n-hint">(the fastest first on its lane or pipe)</span>' : '') : `${num(f.clock_pct ?? 100)}%`;
  const rateRows = (o, dir) => Object.entries(o || {}).map(([it, r]) => `<div class="fl-rate"><i class="bs-c" style="background:${itemColor(it, FLUIDS.has(it))}"></i>${dir} ${esc(itemName(it))}
    <b>${num(r / N)}</b>/min each · <b>${num(r / N * wsum(SEL))}</b> here</div>`).join('');
  // from empty: when this block is at 100%, the whole factory coming up together
  const FA = factory(), up = FA.done.get(SEL), bud = FA.budget.get(SEL);
  const upHTML = up == null ? '' : `<div class="fl-mf">From empty, with what feeds it coming up too: at 100% after <b>${secs(up)}</b>${
    L.fill_limit > 0 && bud != null && bud < L.fill_limit ? ` <span class="n-hint">— split finer than its own manifolds need: what feeds it comes up late, so it must keep pace</span>` : ''}</div>`;
  // how the block splits its feed (by itself, to fill within the limit), then each input's manifold
  const lim = L.fill_limit, sp = split(SEL), bal = sp.bal, k = sp.sizes.length;
  const splitHTML = k > 1 && bal ? `<div class="fl-mf fl-sug"><b>Split early into ${sizesTxt(sp.sizes).replace(/×/g, ' groups of ')}</b>${lim ? `, to fill within ${secs(lim)}` : ', a belt each'}
      — each its own manifold. On each input lane: ${bal.ways.map(x => '1→' + x).join(', then ')} (${bal.splitters} splitter${bal.splitters > 1 ? 's' : ''})${
      bal.loop ? `, ${bal.loop} output${bal.loop > 1 ? 's' : ''} looped back to the front through a merger so the ${k} share exactly` : ''}.
</div>` : '';
  const mfHTML = s.ins.map(it => manifold(SEL, it)).filter(Boolean).map(m => {
    const ups = m.fluid ? P.lifts.filter(l => l.pumps && [...l.legs].some(g => g.to === SEL && g.item === m.item)) : [];
    const pumpTxt = ups.map(l => ` · up ${num(Math.round(l.rise))} m from floor ${l.from + 1}: <b>${l.pumps} × ${esc(PNAME[l.pump]?.replace('Pumps', 'Pump') || l.pump)}</b> on it`).join('');
    const t = m.now.t, loopCr = bal?.loop ? carrier(m.item, m.rate * bal.m / k) : null;
    const way = m.fluid ? 'pipe' : 'belt';
    return `<div class="fl-mf"><b>${esc(itemName(m.item))}</b> ${num(m.rate)}/min on ${m.cr.label}${m.cr.n > 1 ? `, a ${way} to each group` : ''}${pumpTxt}:
      every machine at 100% after <b>${secs(t)}</b>${isFinite(t) ? '' : ` — the ${way} brings ${num(m.now.short)}/min too little`}${
      k > 1 && m.one && m.one.t > t ? ` <span class="n-hint">(one manifold: ${secs(m.one.t)})</span>` : ''}
      <span class="n-hint">— each machine takes ${m.fluid ? `a tank of ${m.hold} m³` : `a stack of ${m.hold}`} first${loopCr ? `; with the loop the lane carries ${num(m.rate * bal.m / k)}/min into the balancer (${loopCr.label})` : ''}</span></div>`;
  }).join('');
  // outputs: the collector's belt, how mergers share it, byproducts
  const outHTML = s.outs.map((it, j) => {
    const r = f.outputs[it] / N * wsum(SEL), cr = carrier(it, r), pct = r / (cr.cap || Infinity) * 100;
    const taken = lines().some(g => (g.inputs || {})[it] > 0);
    return `<div class="fl-mf"><b>${esc(itemName(it))}</b> out ${num(r)}/min on ${cr.label}${cr.n > 1 ? ` — split the collector: ${cr.n} ${cr.fluid ? 'pipes' : 'belts'}` : ` (${Math.round(pct)}% of it)`}.
      ${cr.fluid ? (cr.n === 1 && pct > 99.9 ? 'A full pipe: any hold-up downstream stops the machines at once.' : 'The machines push into it; it holds them back only once full.')
        : cr.n === 1 && pct > 99.9 ? 'Exactly full: each merger along it gives the belt and the machine equal turns — it keeps up, with nothing to spare.'
        : cr.n === 1 ? 'Under a full belt the mergers along it never hold a machine back.' : ''}
      ${j > 0 && !taken ? '<span class="n-warn">A byproduct nothing here takes: send it OUT (a sink or storage) — backed up, it stops the machines.</span>' : ''}</div>`;
  }).join('');
  // sushi or dedicated
  const solids = s.ins.filter(it => !FLUIDS.has(it)), tot = solids.reduce((a, it) => a + f.inputs[it] / N * wsum(SEL), 0), crT = solids.length ? carrier(solids[0], tot) : null;
  const sushiHTML = solids.length < 2 ? '' : crT.n === 1
    ? `<div class="fl-mf"><b>Sushi or dedicated?</b> Its ${solids.length} items together are ${num(tot)}/min — one ${crT.label}.
        ${SEL.sushi ? `On one sushi belt: at the block <b>${sorters(solids.length)} Smart Splitter${sorters(solids.length) > 1 ? 's' : ''}</b> sort each item onto its lane (an item an output — a Programmable Splitter only where one output must take several); end each lane with a <b>Smart Splitter</b> (Overflow → an AWESOME Sink) so one item backing up can't stall the belt.`
          : 'One sushi belt would do — fewer belts to bring, sorted at the block by Smart Splitters. Dedicated belts never jam on a mix.'}
        <label class="fl-in"><input type="checkbox" id="fl-sushi" ${SEL.sushi ? 'checked' : ''}/> Sushi belt in</label></div>`
    : `<div class="fl-mf"><b>Dedicated belts</b>: its items together are ${num(tot)}/min, more than one belt — a belt each.</div>`;
  el.innerHTML = `<div class="n-sent-t" style="margin-top:12px">${esc(rname(f))}</div>
    <div class="n-hint">${n} of ${N} × ${esc(f.machine.replace(/_/g, ' '))} at ${clock} · ${Math.round(s.W)} × ${Math.round(s.D)} m, ${s.rows} row${s.rows > 1 ? 's' : ''}</div>
    ${rateRows(f.inputs, '←')}${rateRows(f.outputs, '→')}
    <div class="fl-rate">⚡ <b>${num(Math.round((f.power_mw || 0) * n / N * 10) / 10)}</b> MW</div>
    ${upHTML}
    <label class="fl-in">Machines <input type="number" id="fl-n" min="1" max="${N}" value="${n}"/> of ${N}</label>
    <label class="fl-in">To a row <input type="number" id="fl-c" min="1" value="${s.cols}"/></label>
    ${splitHTML}${mfHTML}${outHTML}${sushiHTML}
    <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px"><button class="bsm ${SEL.pin ? 'act' : ''}" id="fl-pin" title="Pinned: Tidy leaves it where it is and lays the rest round it (P)">📌 ${SEL.pin ? 'Pinned' : 'Pin'}</button>
      <button class="bsm" id="fl-rot" title="A quarter turn (R)">⟳ Turn</button>
      <select id="fl-mv">${L.floors.map((_, i) => `<option value="${i}" ${i === SEL.floor ? 'selected' : ''}>Floor ${i + 1}</option>`).join('')}</select>
      <button class="bsm dan" id="fl-del" title="Take it off (Delete)">Remove</button></div>`;
  $('fl-n').addEventListener('change', e => { SEL.count = Math.max(1, Math.min(N, +e.target.value || 1)); changed(); });
  $('fl-c').addEventListener('change', e => { SEL.cols = Math.max(1, +e.target.value || 1); changed(); });
  $('fl-sushi')?.addEventListener('change', e => { SEL.sushi = e.target.checked; changed(); });
  $('fl-rot').addEventListener('click', () => { SEL.rot = ((SEL.rot || 0) + 1) % 4; changed(); });
  $('fl-pin').addEventListener('click', () => { if (SEL.pin) delete SEL.pin; else SEL.pin = true; changed(); });
  $('fl-mv').addEventListener('change', e => { SEL.floor = +e.target.value; CUR = SEL.floor; changed(); });
  $('fl-del').addEventListener('click', () => { L.blocks.splice(L.blocks.indexOf(SEL), 1); SEL = null; changed(); });
}

function wire(m) {
  $('fl-x').addEventListener('click', close);
  m.addEventListener('mousedown', e => { if (e.target === m) close(); });
  // a floor's tab: the one the size boxes set, brought into view
  $('fl-tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    CUR = +b.dataset.f; SEL = null; draw();
    $('fl-view').scrollTo({ left: Math.max(0, PADX + offsets()[CUR] * K - 30), behavior: 'smooth' });
  });
  $('fl-add').addEventListener('click', () => { const L = layout(); L.floors.push({ ...L.floors[L.floors.length - 1] }); CUR = L.floors.length - 1; changed(); });
  ['fl-w', 'fl-d'].forEach(id => $(id).addEventListener('change', e => {
    const fl = layout().floors[CUR];
    fl[id === 'fl-w' ? 'w' : 'd'] = Math.max(1, Math.min(60, Math.round(+e.target.value || 1)));
    changed();
  }));
  // the parts list: a tick is built; your game's own costs from its Docs file
  $('fl-insp').addEventListener('change', e => {
    const k = e.target.dataset?.done;
    if (k == null) return;
    const L = layout();
    L.done = L.done || {};
    if (e.target.checked) L.done[k] = true; else delete L.done[k];
    changed();
  });
  $('fl-insp').addEventListener('click', e => {
    if (e.target.id !== 'fl-docs') return;
    e.preventDefault();
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.json' });
    inp.addEventListener('change', async () => {
      const f = inp.files[0];
      if (!f) return;
      const r = await fetch('/api/game-docs', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': f.name }, body: f }).then(x => x.json()).catch(() => ({ error: 'Could not send it.' }));
      if (r.error) { alert(`${r.error}\n\nIt's in your game's folder: CommunityResources/Docs/en-US.json`); return; }
      setLogistics(r.logistics);
      changed();
    });
    inp.click();
  });
  $('fl-out').addEventListener('change', e => {
    const L = layout(), now = outsideFloors(L);
    L.floors.forEach((f, i) => { if (now.includes(i)) f.outside = true; else delete f.outside; });
    if (e.target.checked) L.floors[CUR].outside = true; else delete L.floors[CUR].outside;
    changed();
  });
  $('fl-lim').addEventListener('change', e => {
    const v = Math.max(0, +e.target.value || 0);
    if (v) layout().fill_limit = v; else delete layout().fill_limit;
    changed();
  });
  $('fl-auto').addEventListener('click', () => { autoLay(); changed(); });
  $('fl-guide').addEventListener('click', openGuide);
  $('fl-save').addEventListener('click', () => { fromSave(); });
  // the floor size that holds it on a few floors: every floor that size, laid out again
  $('fl-sum').addEventListener('click', e => {
    const bt = e.target.closest('#fl-roomy');
    if (!bt) return;
    const L = layout(), S = +bt.dataset.s;
    L.floors.forEach(f => { f.w = S; f.d = S; });
    L.blocks = L.blocks.filter(b => b.pin || !lineOf(b.line));          // one block a line again (pinned ones stay), then Tidy
    runTidy();
  });
  $('fl-tidy').addEventListener('click', runTidy);
  $('fl-clear').addEventListener('click', () => {
    const L = layout();
    if (!L.blocks.length || !confirm('Take every block off every floor?')) return;
    L.blocks = []; L.floors = [L.floors[0]]; CUR = 0; SEL = null; changed();
  });
  // a line from the list, dropped on the floor: a block of what isn't placed yet
  $('fl-lines').addEventListener('dragstart', e => {
    const l = e.target.closest('[data-line]');
    if (l) e.dataTransfer.setData('text/x-line', l.dataset.line);
  });
  const view = $('fl-view');
  // a point of the drawing, in metres: across all the floors side by side, and down
  const at = e => { const r = $('fl-svg').getBoundingClientRect(); return [(e.clientX - r.left - PADX) / K, (e.clientY - r.top - TOP) / K]; };
  view.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/x-line')) e.preventDefault(); });
  view.addEventListener('drop', e => {
    const key = e.dataTransfer.getData('text/x-line'), f = lineOf(key);
    if (!f) return;
    e.preventDefault();
    const [gx, y] = at(e), [fi, x] = floorAt(gx), left = f.machines_final - placed(key);
    CUR = fi;
    const b = { id: nextId(), line: key, floor: fi, x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)), count: Math.max(1, left), rot: 0 };
    b.cols = autoCols(f, b.count);
    const sh = shape(b), fl = layout().floors[fi];               // kept on the floor where it can be
    b.x = Math.max(0, Math.min(b.x, Math.floor(fl.w * FOUND - sh.W)));
    b.y = Math.max(0, Math.min(b.y, Math.floor(fl.d * FOUND - sh.D)));
    layout().blocks.push(b);
    SEL = b;
    changed();
  });
  // a block: click picks it, drag moves it (1 m steps)
  // a block: click picks it, drag moves it (1 m steps) — onto another floor too; a floor: click picks it
  $('fl-svg').addEventListener('mousedown', e => {
    const dk = e.target.closest('[data-dock]');
    if (dk) {                                   // a dock: belt → truck → train → belt (a fluid: pipe ⇄ train)
      const L = layout(), k = dk.dataset.dock, it = k.slice(k.indexOf(':') + 1), fluid = FLUIDS.has(it);
      const d = [...new Set(links().map(n => n.dock).filter(Boolean))].find(x => `${x.side}:${x.item}` === k);
      const order = fluid ? ['belt', 'train'] : ['belt', 'truck', 'train'], now = d ? station(d).kind : 'belt';
      L.docks = L.docks || {};
      L.docks[k] = order[(order.indexOf(now) + 1) % order.length];
      changed();
      return;
    }
    // a belt: drag it through a point; a lift: drag it to a spot
    const run = e.target.closest('[data-r]'), lift = e.target.closest('.fl-lift[data-l]');
    if ((run || lift) && P) {
      e.preventDefault();
      const r = run ? (([fi, i]) => ({ fi: +fi, r: P.floors[+fi]?.runs[+i] }))(run.dataset.r.split(':')) : null, l = lift ? P.lifts[+lift.dataset.l] : null;
      let to = null;
      const mv = ev => {
        const [gx, y] = at(ev), [fi, x] = floorAt(gx);
        to = { fi, at: [Math.round(x) + 0.5, Math.round(y) + 0.5] };
        $('fl-tip').style.display = 'none';
        let m = $('fl-ghost');
        if (!m) { m = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); m.id = 'fl-ghost'; m.setAttribute('r', 6); m.setAttribute('class', 'fl-via'); $('fl-svg').appendChild(m); }
        m.setAttribute('cx', PADX + (offsets()[fi] + to.at[0]) * K); m.setAttribute('cy', TOP + to.at[1] * K);
      };
      const done = () => {
        window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', done);
        $('fl-ghost')?.remove();
        if (!to) { const k = (r?.r || l)?.key; FOCUS = FOCUS === k ? null : k; SEL = null; draw(); return; }
        const L = layout();
        if (r?.r && to.fi === r.fi) { L.via = L.via || {}; r.r.legs.forEach(pt => { L.via[viaKey(pt)] = { floor: to.fi, at: to.at }; }); changed(); }
        else if (l && to.fi >= Math.min(l.from, l.to) && to.fi <= Math.max(l.from, l.to)) { L.lift_at = L.lift_at || {}; L.lift_at[`${l.key}|${l.from}|${l.to}`] = to.at; changed(); }
      };
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', done);
      return;
    }
    const g = e.target.closest('[data-b]');
    if (!g) {
      const f = e.target.closest('[data-f]');
      if (f) CUR = +f.dataset.f;
      if (SEL || f || FOCUS) { SEL = null; FOCUS = null; draw(); }
      return;
    }
    e.preventDefault();
    const b = layout().blocks[+g.dataset.b];
    SEL = b; CUR = b.floor; FOCUS = null;
    const [gx0, y0] = at(e), gdx = gx0 - offsets()[b.floor] - b.x, gdy = y0 - b.y;
    let moved = false;
    FROZEN = factory(); DRAG = true;
    const move = ev => {
      const [gx, y] = at(ev), [fi, x] = floorAt(gx);
      const nx = Math.round(x - gdx), ny = Math.round(y - gdy);
      if (nx === b.x && ny === b.y && fi === b.floor) return;
      b.x = nx; b.y = ny; b.floor = fi; CUR = fi; moved = true;
      draw();
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      FROZEN = null; DRAG = false;
      if (moved) changed(); else draw();
    };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  });
  // a point you dragged a belt through: double-click to let it go
  $('fl-svg').addEventListener('dblclick', e => {
    const v = e.target.closest('[data-via]');
    if (!v) return;
    delete layout().via[v.dataset.via];
    changed();
  });
  view.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    K = Math.max(1.5, Math.min(24, K * Math.exp(-e.deltaY * 0.0015)));
    draw();
  }, { passive: false });
  // hover: what a belt carries, from where to where; what a lift lifts
  view.addEventListener('mousemove', e => {
    const tip = $('fl-tip'), r = e.target.closest('[data-r]'), l = e.target.closest('[data-l]');
    if ((!r && !l) || !P) { tip.style.display = 'none'; return; }
    const who = x => (x === 'IN' ? 'IN (from outside)' : x === 'OUT' ? 'OUT' : esc(rname(lineOf(x.line))));
    const n = r ? (([fi, i]) => P.floors[+fi]?.runs[+i])(r.dataset.r.split(':')) : P.lifts[+l.dataset.l];
    if (!n) return;
    const items = [...n.items].map(itemName).map(esc).join(' + '), ways = [...new Set([...n.legs].map(g => `${who(g.from)} → ${who(g.to)}`))];
    tip.innerHTML = `<b>${n.key.startsWith('sushi:') ? `Sushi: ${items}` : items} ${num(n.rate)}/min</b><br>${n.cr.label}${n.cr.limit ? ' (its limit does the splitting)' : ''}${
      r ? ` · ${n.end - n.start + 1} m` : `<br><span>a ${n.cr.fluid ? 'pipe' : 'lift'}, floor ${n.from + 1} → ${n.to + 1}, ${num(Math.round(n.rise))} m${n.pumps ? ` · ${n.pumps} pump${n.pumps > 1 ? 's' : ''}` : ''}</span>`}<br><span>${ways.slice(0, 4).join('<br>')}${ways.length > 4 ? `<br>+${ways.length - 4} more` : ''}</span>`;
    const vr = view.getBoundingClientRect();
    tip.style.display = 'block'; tip.style.left = `${e.clientX - vr.left + view.scrollLeft + 12}px`; tip.style.top = `${e.clientY - vr.top + view.scrollTop + 12}px`;
  });
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && m.classList.contains('show') && (SEL || FOCUS)) { e.preventDefault(); e.stopPropagation(); SEL = null; FOCUS = null; draw(); return; }
    if (!m.classList.contains('show') || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName) || !SEL) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); layout().blocks.splice(layout().blocks.indexOf(SEL), 1); SEL = null; changed(); }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); SEL.rot = ((SEL.rot || 0) + 1) % 4; changed(); }
    else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); if (SEL.pin) delete SEL.pin; else SEL.pin = true; changed(); }
    else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const d = e.shiftKey ? FOUND : 1;
      if (e.key === 'ArrowLeft') SEL.x -= d; else if (e.key === 'ArrowRight') SEL.x += d; else if (e.key === 'ArrowUp') SEL.y -= d; else SEL.y += d;
      changed();
    }
  });
  document.addEventListener('factory-restored', () => { SEL = null; draw(); });
}
