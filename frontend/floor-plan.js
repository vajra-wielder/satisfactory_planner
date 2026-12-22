/**
 * floor-plan.js — a factory's lines on floors, worked out: each block's shape, its
 * manifolds, the belts, pipes and lifts between blocks, how it all comes up from
 * empty, and what it takes to build. floors.js draws it; floor-lay.js lays it out.
 *
 * Blocks. Each line placed is a block of its machines at their real
 * footprint, in rows. A machine's inputs are on its front edge and its outputs
 * on its back, a port each (fluids too); every input item has its own belt
 * lane in front of each row, every output item its own lane behind. A feeder
 * down the left brings each input to its lanes, a collector down the right
 * takes each output away.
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
 * Kept with the factory (SC.floor_layout), and never re-solved for.
 */
import { RESULT, SC, FLUIDS, MACHINE_SIZE, STACKS, CYCLES, RECIPES, LOGISTICS, PROGRESS, TRANSPORT, BUILT, HEAD_LIFT } from './state.js';
import { manifoldTree, feedTree, simulateFill, planGroups, groupSizes, balancer, simulateFactory } from './geometry.js';
import { carrier as carrier0, ordered, rname } from './ui.js';

// what carries an item at a rate: asked thousands of times a draw, so remembered
const CMEMO = new Map();
export const carrier = (item, rate) => {
  const k = `${item}|${Math.round(rate * 1000)}|${PROGRESS.belt}|${PROGRESS.pipe}`;
  let v = CMEMO.get(k);
  if (!v) { if (CMEMO.size > 5000) CMEMO.clear(); v = carrier0(item, rate); CMEMO.set(k, v); }
  return v;
};

export const FOUND = 8, GAP = 1, BELT = 1, STEP = 1.5, PAD = 0.5, BELT_LAYER = 4;
export const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const num = v => (Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : +v.toFixed(2)).toLocaleString();
export let CUR = 0;                              // the floor whose size the bar sets
export const onFloor = i => { CUR = i; };

// ── The model ──
export function layout() {
  if (!SC.floor_layout || !Array.isArray(SC.floor_layout.floors) || !SC.floor_layout.floors.length)
    SC.floor_layout = { floors: [{ w: 12, d: 12 }], blocks: [] };
  SC.floor_layout.blocks = SC.floor_layout.blocks || [];
  return SC.floor_layout;
}
const LMEMO = new WeakMap();                 // the plan's lines in build order, once per plan
export const lines = () => {
  if (!RESULT) return [];
  // power goes by wire, not belt: not an input or output here
  const noPower = f => (f.outputs?.Power != null || f.inputs?.Power != null
    ? { ...f, outputs: Object.fromEntries(Object.entries(f.outputs || {}).filter(([k]) => k !== 'Power')), inputs: Object.fromEntries(Object.entries(f.inputs || {}).filter(([k]) => k !== 'Power')) } : f);
  if (!LMEMO.has(RESULT)) LMEMO.set(RESULT, ordered((RESULT.flows || []).filter(f => f.machines_final > 0).map(noPower)));
  return LMEMO.get(RESULT);
};
export const lineOf = key => lines().find(f => f.recipe_key === key);
// Each machine's clock in a block, against the line's average (1 = average).
export const evenable = f => !(f.layout || []).some(g => (g.shards || 0) > 0 || (g.sloops || 0) > 0);
// (a line's clocks sorted once; a block's, once per where it starts in them — the same array each time: not to be changed)
const LCLK = new WeakMap(), ONES = new Map(), SIGS = new WeakMap(), BEFORE = new WeakMap();
export const avgClock = f => (f.layout?.length ? f.layout.reduce((a, g) => a + g.count * (+g.clock_pct || 100), 0) / f.layout.reduce((a, g) => a + g.count, 0) : +f.clock_pct || 100);
export function clocksOf(b) {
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
export const wsum = b => { const w = clocksOf(b); let v = SUMS.get(w); if (v == null) SUMS.set(w, (v = w.reduce((a, x) => a + x, 0))); return v; };   // the block's machines, in average machines
export const placed = key => layout().blocks.filter(b => b.line === key).reduce((a, b) => a + b.count, 0);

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
  return { f, l, h, W: box[2], D: box[3], box, machines, lanes, stubs, feeders, collectors, splitters, balancers, feeds, loops,
           cols, rows, sizes, bal, balIns, ins, outs, in: inAt, out: outAt, BW,
           w: clocksOf(b), clock: f ? avgClock(f) : 100 };
}
// a row's tee from its output pipe back into its input: across the machine and the pipes between
function loopM(f, it) {
  const l = (MACHINE_SIZE[f?.machine] || [8, 8, 8])[1], ins = Object.keys(f?.inputs || {}), outs = Object.keys(f?.outputs || {});
  return l + 2 * PAD + (ins.length + 2 * Math.max(0, outs.indexOf(it))) * STEP + BELT;
}
// How many to a row by itself: as many as fit the floor's width
export function autoCols(f, n, bw = 0, across = null) {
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
export function links() {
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
export const setBoard = d => { BOARD = d; };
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
export function station(d) {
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
export const outsideFloors = L => { const o = L.floors.map((f, i) => (f.outside ? i : -1)).filter(i => i >= 0); return o.length ? o : [0]; };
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
export const DIST = new Map();
export const viaKey = pt => `${legKey(pt)}|${pt.floor}`;                 // a way's part on one floor
const legKey = n => `${n.from === 'IN' ? 'IN' : n.from.id}|${n.to === 'OUT' ? 'OUT' : n.to.id}|${n.item}`;
// not routed yet: from where the blocks stand, and a floor's height for each floor up or down
export const guess = n => {
  const at = x => (x === 'IN' || x === 'OUT' ? [...n.dock.at, n.dock.floor] : [x.x, x.y, x.floor]);
  const a = at(n.from), b = at(n.to);
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) * 15 + 10;
};
export let FROZEN = null;                           // while Tidy tries layouts, or a block is dragged: the splits as they were
export const holdSplits = FA => { FROZEN = FA; };   // (a factory(), or null: let go)
// a block's first batch: what it makes comes out a batch's time after it starts (its fastest machine's)
const lagOf = b => {
  const f = lineOf(b.line), c = CYCLES[b.line] ?? CYCLES[f?.recipe_key] ?? 0;
  if (!c) return 0;
  // its fastest machine's clock (power shards): at 250% a craft takes 2/5 the time; somersloops don't change it
  const top = Math.max(...clocksOf(b)) * avgClock(f) || 100;
  return c * 100 / top;
};
// fixed: the splits held (Tidy trying layouts) — the start-up of the blocks where they now stand, on them
export function factory(fixed = null, fixedPrime = null) {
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
export const GRIDS = new Map();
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
let MINE = new Uint8Array(0);                 // the routed item's own cells (1), cleared after each search
function astar(g, a, b, F, key, cross = 4) {
  const { W, D } = g, n = W * D;
  const cell = p => [Math.min(W - 1, Math.max(0, Math.floor(p[0]))), Math.min(D - 1, Math.max(0, Math.floor(p[1])))];
  const [sx, sy] = cell(a), [tx, ty] = cell(b), ks = F.keys.get(key);
  // the distance left, weighed: a cell on the item's own belts costs as little as 0.35; with none of them down
  // yet, every cell costs 1 at least — the same shortest way, found several times sooner
  const hw = ks && ks.size ? 0.35 : 1;
  if (MINE.length < n) MINE = new Uint8Array(n);
  if (ks) for (const c of ks) MINE[c] = 1;
  try { return astarJS(g, sx, sy, tx, ty, F.occ, MINE, cross, hw); } finally { if (ks) for (const c of ks) MINE[c] = 0; }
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
export function travel(n, cr) {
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
  // each floor: its cells' belts — how many items run on each, and each item's cells — for the router; which
  // belts and how many of each, for the rest
  const floors = L.floors.map((fl, fi) => {
    const n = Math.max(1, Math.ceil(fl.w * FOUND)) * Math.max(1, Math.ceil(fl.d * FOUND));
    const F = { fi, n, use: new Map(), keys: new Map(), edges: new Map(), nodes: new Map(), ends: [] };
    F.occ = new Uint8Array(n);
    return F;
  });
  // each cell: which belts (by item, or sushi belt) run on it, how many of them
  const take = (F, cells, key, d) => {
    const occ = F.occ;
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
export const sorters = k => Math.max(1, Math.ceil((k - 1) / 2));      // Smart Splitters for a sushi belt of k items
// Everything besides the machines: belts and lifts by tier, pipes, splitters
// and mergers (manifolds, balancers, where belts join and part), sushi…
export function partsOf(P, only = null) {        // only: one floor's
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
