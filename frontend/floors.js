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
 * every machine runs at 100%. Over the limit you set, it suggests the fewest
 * groups — an early splitter (1→2, 1→3, …) feeding each its own manifold —
 * that fill within it; uneven groups still level out (the smaller backs up,
 * the splitter sends the rest on), equal ones fill soonest. A lane that takes
 * more than one belt is fed in groups, a belt each. On the way out, mergers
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
 * the block by a Programmable Splitter, each lane ending in a Smart Splitter
 * (Overflow → an AWESOME Sink) so one item backing up can't stall the rest.
 *
 * Saved with the factory (SC.floor_layout): undoable, saved by itself, never
 * re-solved for.
 */
import { RESULT, SC, itemName, FLUIDS, MACHINE_SIZE, STACKS, mCol, MABBR } from './state.js';
import { itemColor, manifoldTree, groupTree, simulateFill, groupsFor, evenSplit } from './geometry.js';
import { carrier, ordered, rname } from './ui.js';

const FOUND = 8, GAP = 1, BELT = 1, STEP = 1.5, PAD = 0.5, BELT_LAYER = 4;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = v => (Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : +v.toFixed(2)).toLocaleString();
const secs = t => (!isFinite(t) ? 'over 4 h' : t < 90 ? `${Math.round(t)} s` : `${(t / 60).toFixed(t < 600 ? 1 : 0)} min`);

let CUR = 0, SEL = null, K = 6;          // the floor shown, the block picked, px per metre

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
const lines = () => ordered((RESULT?.flows || []).filter(f => f.machines_final > 0));
const lineOf = key => lines().find(f => f.recipe_key === key);
const placed = key => layout().blocks.filter(b => b.line === key).reduce((a, b) => a + b.count, 0);
const groupSizes = (n, k) => { const g = Math.max(1, Math.min(k || 1, n)); return Array.from({ length: g }, (_, i) => Math.floor(n / g) + (i < n % g ? 1 : 0)); };

// A block's shape, in floor metres as placed: its box, machines, lanes,
// feeders and collectors, the stubs to each port, the early split's splitters,
// where each item comes in (top of its feeder) and goes out (foot of its collector)
export function shape(b) {
  const f = lineOf(b.line);
  const [w, l, h] = MACHINE_SIZE[f?.machine] || [8, 8, 8];
  const ins = Object.keys(f?.inputs || {}), outs = Object.keys(f?.outputs || {});
  const n = Math.max(1, b.count), cols = Math.max(1, Math.min(n, b.cols || autoCols(f, n))), rows = Math.ceil(n / cols);
  const left = PAD + ins.length * STEP, right = PAD + outs.length * STEP;
  const front = PAD + ins.length * STEP, back = PAD + outs.length * STEP, rowH = front + l + back;
  const W = left + cols * w + (cols - 1) * GAP + right, D = rows * rowH;
  // local (unrotated) → floor: a quarter turn clockwise per rot
  const rot = ((b.rot || 0) % 4 + 4) % 4;
  const tf = (x, y) => {
    let p = [x, y];
    for (let i = 0; i < rot; i++) p = [(i % 2 ? W : D) - p[1], p[0]];
    return [b.x + p[0], b.y + p[1]];
  };
  const rect = (x, y, rw, rh) => { const a = tf(x, y), c = tf(x + rw, y + rh); return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.abs(c[0] - a[0]), Math.abs(c[1] - a[1])]; };
  const machines = [], lanes = [], stubs = [], splitters = [];
  const sizes = groupSizes(n, b.groups), starts = sizes.map((_, i) => sizes.slice(0, i).reduce((a, x) => a + x, 0));
  const rowLen = r => { const k = Math.min(cols, n - r * cols); return k * w + (k - 1) * GAP; };
  const colX = j => W - right + PAD + j * STEP;                      // output j's collector
  for (let r = 0; r < rows; r++) {
    const y0 = r * rowH, k = Math.min(cols, n - r * cols);
    ins.forEach((it, j) => lanes.push({ item: it, dir: 'in', r: rect(PAD + j * STEP, y0 + PAD + j * STEP, left + rowLen(r) - PAD - j * STEP, BELT) }));
    outs.forEach((it, j) => lanes.push({ item: it, dir: 'out', r: rect(left, y0 + front + l + PAD + j * STEP, colX(j) + BELT - left, BELT) }));
    for (let c = 0; c < k; c++) {
      const i = r * cols + c, mx = left + c * (w + GAP), my = y0 + front;
      machines.push({ i, r: rect(mx, my, w, l) });
      ins.forEach((it, j) => {
        const px = mx + w * (j + 1) / (ins.length + 1);
        stubs.push({ item: it, a: tf(px, y0 + PAD + j * STEP + BELT / 2), b: tf(px, my) });
        if (sizes.length > 1 && starts.includes(i)) splitters.push({ item: it, at: tf(px, y0 + PAD + j * STEP + BELT / 2) });
      });
      outs.forEach((it, j) => {
        const px = mx + w * (j + 1) / (outs.length + 1);
        stubs.push({ item: it, a: tf(px, my + l), b: tf(px, y0 + front + l + PAD + j * STEP + BELT / 2) });
      });
    }
  }
  const feeders = ins.map((it, j) => ({ item: it, r: rect(PAD + j * STEP, 0, BELT, (rows - 1) * rowH + PAD + j * STEP + BELT) }));
  const collectors = outs.map((it, j) => { const y = front + l + PAD + j * STEP; return { item: it, r: rect(colX(j), y, BELT, D - y) }; });
  const inAt = Object.fromEntries(ins.map((it, j) => [it, tf(PAD + j * STEP + BELT / 2, 0)]));
  const outAt = Object.fromEntries(outs.map((it, j) => [it, tf(colX(j) + BELT / 2, D)]));
  const box = rect(0, 0, W, D);
  return { f, w, l, h, W: box[2], D: box[3], box, machines, lanes, stubs, feeders, collectors, splitters, cols, rows, sizes,
           ins, outs, in: inAt, out: outAt };
}
// How many to a row by itself: as many as fit the floor's width
function autoCols(f, n) {
  const fl = layout().floors[CUR] || { w: 12 };
  const [w] = MACHINE_SIZE[f?.machine] || [8];
  const ins = Object.keys(f?.inputs || {}).length, outs = Object.keys(f?.outputs || {}).length;
  return Math.max(1, Math.min(n, Math.floor((fl.w * FOUND - 2 * PAD - (ins + outs) * STEP + GAP) / (w + GAP))));
}

// ── Manifolds ──
// One input lane of a block: each machine's need, the belt's rate, how long it
// takes to reach 100% as grouped now, the best grouping within the limit
const MEMO = new Map();
const SIM = hold => ({ hold, dt: 1, max: 4 * 3600 });   // long manifolds take an hour or more
export function manifold(b, item) {
  const f = lineOf(b.line);
  if (!f || !(f.inputs?.[item] > 0)) return null;
  const per = f.inputs[item] / f.machines_final, n = b.count, rate = per * n, cr = carrier(item, rate);
  const limit = layout().fill_limit || 0, fluid = FLUIDS.has(item), hold = STACKS[item] || 100;
  const key = [item, per, n, b.groups || 1, limit, hold].join('|');
  if (MEMO.has(key)) return MEMO.get(key);
  const needs = Array(n).fill(per), sizes = groupSizes(n, b.groups);
  const tree = sizes.length > 1 ? groupTree(needs, sizes).node : manifoldTree(needs);
  const now = fluid ? null : simulateFill(tree, rate, SIM(hold));
  const best = fluid || !limit || now.t <= limit ? null : groupsFor(needs, rate, limit, SIM(hold)).best;
  const out = { item, per, n, rate, cr, hold, fluid, now, best, sizes };
  if (MEMO.size > 400) MEMO.clear();
  MEMO.set(key, out);
  return out;
}

// ── Routing ──
// Every way an item has to go: from the block making it (its collector) to the
// block taking it (its feeder), or from IN / to OUT
function legs() {
  const L = layout(), blocks = L.blocks.filter(b => lineOf(b.line)), out = [];
  const sh = new Map(blocks.map(b => [b, shape(b)]));
  const dockIn = [0, (L.floors[0].d * FOUND) / 2], dockOut = [L.floors[0].w * FOUND, (L.floors[0].d * FOUND) / 2];
  const byLine = {};
  blocks.forEach(b => (byLine[b.line] = byLine[b.line] || []).push(b));
  const share = bs => { const t = bs.reduce((a, b) => a + b.count, 0) || 1; return bs.map(b => [b, b.count / t]); };
  const flows = lines(), made = {}, used = {};
  flows.forEach(f => Object.entries(f.outputs || {}).forEach(([it, r]) => (made[it] = made[it] || []).push([f, r])));
  flows.forEach(f => Object.entries(f.inputs || {}).forEach(([it, r]) => { used[it] = (used[it] || 0) + r; }));
  // a sushi block: its solid inputs come on one belt, into its first feeder
  const sushi = (c, it) => c.sushi && !FLUIDS.has(it);
  const into = (c, it) => (sushi(c, it) ? sh.get(c).in[sh.get(c).ins.find(x => !FLUIDS.has(x))] : sh.get(c).in[it]);
  const keyOf = (c, it) => (sushi(c, it) ? `sushi:${c.id}` : it);
  flows.forEach(f => {
    const takers = share(byLine[f.recipe_key] || []);
    Object.entries(f.inputs || {}).forEach(([it, rate]) => {
      if (!takers.length) return;
      const makers = (made[it] || []).filter(([g]) => g !== f), madeTot = makers.reduce((a, [, r]) => a + r, 0);
      const fromMakers = Math.min(rate, madeTot * (rate / Math.max(used[it] || rate, 1e-9)));
      takers.forEach(([c, sc]) => {
        let inside = 0;
        makers.forEach(([g, r]) => share(byLine[g.recipe_key] || []).forEach(([p, sp]) => {
          const v = fromMakers * (r / (madeTot || 1)) * sc * sp;
          if (v > 1e-6) { inside += v; out.push({ item: it, key: keyOf(c, it), rate: v, from: p, to: c, fl: [p.floor, c.floor], a: sh.get(p).out[it], b: into(c, it) }); }
        }));
        const outside = rate * sc - inside;           // not made here, or by a line not placed: from IN
        if (outside > 1e-6) out.push({ item: it, key: keyOf(c, it), rate: outside, from: 'IN', to: c, fl: [0, c.floor], a: dockIn, b: into(c, it) });
      });
    });
    Object.entries(f.outputs || {}).forEach(([it, rate]) => {       // what no line here takes: OUT
      const tot = (made[it] || []).reduce((a, [, r]) => a + r, 0);
      const left = rate - Math.min(rate, (used[it] || 0) * rate / Math.max(tot, 1e-9));
      if (left > 1e-6) takers.forEach(([p, sp]) => out.push({ item: it, key: it, rate: left * sp, from: p, to: 'OUT', fl: [p.floor, 0], a: sh.get(p).out[it], b: dockOut }));
    });
  });
  return { legs: out, sh };
}

// What a floor's cells cost to cross: machines can't be; lanes, feeders and collectors can, dearly
const GRIDS = new Map();
function grid(L, sh, floor) {
  const fl = L.floors[floor], W = Math.max(1, Math.ceil(fl.w * FOUND)), D = Math.max(1, Math.ceil(fl.d * FOUND));
  const key = `${floor}|${W}|${D}|${[...sh].filter(([b]) => b.floor === floor).map(([b]) => `${b.id}:${b.x},${b.y},${b.rot},${b.count},${b.cols},${b.groups}`).join(';')}`;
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
  });
  if (GRIDS.size > 60) GRIDS.clear();
  const g = { W, D, c };
  GRIDS.set(key, g);
  return g;
}

// A* on the 1 m grid: four ways, a turn costs a little more; a cell another
// belt of the same item already runs on is cheap (they share it), one another
// item runs on dear (a crossing). → the cells, in order, or null
function astar(g, a, b, use, key) {
  const { W, D, c } = g;
  const cell = p => [Math.min(W - 1, Math.max(0, Math.floor(p[0]))), Math.min(D - 1, Math.max(0, Math.floor(p[1])))];
  const [sx, sy] = cell(a), [tx, ty] = cell(b);
  const S = sy * W + sx, T = ty * W + tx, DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  if (S === T) return [S];
  const best = new Float32Array(W * D * 4).fill(Infinity), from = new Int32Array(W * D * 4).fill(-1), heap = [];
  const push = (f, s) => { heap.push([f, s]); let i = heap.length - 1; while (i) { const q = (i - 1) >> 1; if (heap[q][0] <= heap[i][0]) break; [heap[q], heap[i]] = [heap[i], heap[q]]; i = q; } };
  const pop = () => { const t = heap[0], e = heap.pop(); if (heap.length) { heap[0] = e; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
  for (let d = 0; d < 4; d++) { best[S * 4 + d] = 0; push((Math.abs(sx - tx) + Math.abs(sy - ty)) * 0.35, S * 4 + d); }
  let end = -1, n = 0;
  while (heap.length && n++ < 400000) {
    const [, s] = pop(), cc = s >> 2, d = s & 3;
    if (cc === T) { end = s; break; }
    const x = cc % W, y = (cc / W) | 0;
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const nx = x + DIRS[nd][0], ny = y + DIRS[nd][1];
      if (nx < 0 || ny < 0 || nx >= W || ny >= D) continue;
      const nc = ny * W + nx;
      let step = nc === T || nc === S ? 1 : c[nc];
      if (!isFinite(step)) continue;
      const u = use.get(nc);
      if (u) step = u.has(key) ? step * 0.35 : step + 4;
      const gg = best[s] + step + (nd !== d ? 2 : 0), ns = nc * 4 + nd;
      if (gg < best[ns]) { best[ns] = gg; from[ns] = s; push(gg + (Math.abs(nx - tx) + Math.abs(ny - ty)) * 0.35, ns); }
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
// what a belt of these items at this rate takes (a sushi belt: belts, as one)
const crOf = (key, items, rate) => carrier(key.startsWith('sushi:') ? [...items].find(i => !FLUIDS.has(i)) || 'Iron_Plate' : [...items][0], rate);

// Everything the floors show: blocks, belts (shared runs, with their mergers
// and splitters), lifts, crossings, problems
export function plan() {
  const L = layout(), { legs: ls, sh } = legs();
  const parts = [], lifts = new Map();
  ls.forEach(n => {
    const [p, q] = n.fl;
    if (!L.floors[p] || !L.floors[q]) return;
    if (p === q) { parts.push({ ...n, floor: p }); return; }
    const at = shaft(L, sh, p, q, n.a);
    const k = `${at}|${n.key}|${p}|${q}`;
    const lf = lifts.get(k) || { at, key: n.key, items: new Set(), rate: 0, from: p, to: q, legs: new Set() };
    lf.rate += n.rate; lf.items.add(n.item); lf.legs.add(n);
    lifts.set(k, lf);
    parts.push({ ...n, floor: p, b: at }, { ...n, floor: q, a: at });
  });
  // the biggest first: they take the straight ways, the rest join them or go round
  parts.sort((x, y) => y.rate - x.rate);
  const floors = L.floors.map(() => ({ use: new Map(), edges: new Map(), nodes: new Map(), ends: [] }));
  parts.forEach(pt => {
    const F = floors[pt.floor], g = grid(L, sh, pt.floor);
    const cells = astar(g, pt.a, pt.b, F.use, pt.key) || [];
    cells.forEach(c => { if (!F.use.has(c)) F.use.set(c, new Set()); F.use.get(c).add(pt.key); });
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
                              cr: crOf(r.key, r.items, r.rate) }));
    F.junctions = [...F.nodes.values()].filter(n => n.ins.size > 1 || n.outs.size > 1)
      .map(n => ({ at: [n.c % W + 0.5, ((n.c / W) | 0) + 0.5], kind: n.ins.size > 1 ? 'merge' : 'split', key: n.key }));
    F.crossings = [...F.use].filter(([, s]) => s.size > 1).map(([c]) => [c % W + 0.5, ((c / W) | 0) + 0.5]);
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
  return { L, sh, floors, lifts: [...lifts.values()].map(l => ({ ...l, cr: crOf(l.key, l.items, l.rate) })), bad, heights };
}

// ── Laying it out by itself ──
// What isn't placed: line by line in build order, a block each, down the floor;
// a floor that's full makes the next one
export function autoLay() {
  const L = layout();
  let floor = 0, y = 0;
  const used = L.blocks.filter(b => b.floor === floor).map(b => shape(b).box);
  if (used.length) y = Math.max(...used.map(r => r[1] + r[3])) + 2;
  lines().forEach(f => {
    const left = f.machines_final - placed(f.recipe_key);
    if (left <= 0) return;
    const b = { id: nextId(), line: f.recipe_key, floor, x: 2, y, count: left, rot: 0 };
    b.cols = autoCols(f, left);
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
const nextId = () => 1 + Math.max(0, ...layout().blocks.map(b => b.id || 0));

// ── The window ──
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
            <span class="fl-size" title="How long a manifold may take to bring every machine to 100% from empty (each machine takes a full stack into its input slot before items pass it by). Over it, the block says how to split its feed">Fill within <input type="number" id="fl-lim" min="0" step="5" placeholder="any"/> s</span>
            <button class="bsm" id="fl-auto" title="Place what isn't placed yet: line by line, row after row, a floor after another">Auto-lay the rest</button>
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
  draw();
}
const close = () => $('fl-modal')?.classList.remove('show');
let P = null;                         // the plan last drawn (for the tips)

function draw() {
  const m = $('fl-modal');
  if (!m?.classList.contains('show')) return;
  if (!lines().length) { $('fl-lines').innerHTML = '<p class="n-hint">Solve first: the plan\'s lines are what you place.</p>'; $('fl-svg').innerHTML = ''; return; }
  P = plan();
  const L = P.L;
  CUR = Math.min(CUR, L.floors.length - 1);
  const fl = L.floors[CUR], F = P.floors[CUR];
  $('fl-lines').innerHTML = lines().map(f => {
    const c = mCol(f.machine), p = placed(f.recipe_key), n = f.machines_final;
    return `<div class="fl-line ${p >= n ? 'done' : ''}" draggable="true" data-line="${esc(f.recipe_key)}">
      <span class="rl-m" style="background:${c}22;color:${c};border:1px solid ${c}44">${MABBR[f.machine] || f.machine}</span>
      <span class="fl-ln">${esc(rname(f))}</span><b class="${p > n ? 'n-warn' : ''}">${p}/${n}</b></div>`;
  }).join('') + (L.blocks.some(b => !lineOf(b.line)) ? '<p class="n-warn">Some blocks are of lines this plan no longer runs — red, Remove them.</p>' : '');
  $('fl-tabs').innerHTML = L.floors.map((_, i) => `<button type="button" data-f="${i}" class="${i === CUR ? 'on' : ''}">Floor ${i + 1}</button>`).join('');
  $('fl-w').value = fl.w; $('fl-d').value = fl.d;
  if (document.activeElement !== $('fl-lim')) $('fl-lim').value = L.fill_limit || '';
  const Wm = fl.w * FOUND, Dm = fl.d * FOUND, pad = 30;
  const X = v => pad + v * K, Y = v => pad + v * K, pt = p => `${X(p[0])},${Y(p[1])}`;
  const col = (key, it) => (key.startsWith('sushi:') ? '#e5e7eb' : itemColor(it, FLUIDS.has(it)));
  let g = `<rect class="fl-floor" x="${X(0)}" y="${Y(0)}" width="${Wm * K}" height="${Dm * K}"/>`;
  for (let x = 0; x <= Wm + 1e-6; x += FOUND) g += `<line class="fl-g" x1="${X(x)}" y1="${Y(0)}" x2="${X(x)}" y2="${Y(Dm)}"/>`;
  for (let y = 0; y <= Dm + 1e-6; y += FOUND) g += `<line class="fl-g" x1="${X(0)}" y1="${Y(y)}" x2="${X(Wm)}" y2="${Y(y)}"/>`;
  // blocks: lanes, feeders, collectors, machines and their ports, the early split
  L.blocks.forEach((b, bi) => {
    if (b.floor !== CUR) return;
    const s = P.sh.get(b);
    if (!s) {
      g += `<g class="fl-b gone" data-b="${bi}"><rect x="${X(b.x)}" y="${Y(b.y)}" width="${8 * K}" height="${8 * K}"/><text x="${X(b.x) + 4}" y="${Y(b.y) + 14}">not in the plan</text></g>`;
      return;
    }
    const c = mCol(s.f.machine), bad = P.bad.has(b), N = s.f.machines_final;
    const mainOut = s.outs[0], perOut = mainOut ? s.f.outputs[mainOut] / N : 0;
    const fills = s.ins.filter(it => !FLUIDS.has(it)).map(it => manifold(b, it)).filter(Boolean);
    const slow = fills.reduce((a, x) => Math.max(a, x.now?.t || 0), 0), over = L.fill_limit && slow > L.fill_limit;
    const ic = it => itemColor(it, FLUIDS.has(it));
    g += `<g class="fl-b ${bad ? 'bad' : ''} ${SEL === b ? 'sel' : ''}" data-b="${bi}">
      <rect class="fl-bb" x="${X(s.box[0])}" y="${Y(s.box[1])}" width="${s.box[2] * K}" height="${s.box[3] * K}"/>
      ${[...s.lanes, ...s.feeders, ...s.collectors].map(l => `<rect class="fl-lane" x="${X(l.r[0])}" y="${Y(l.r[1])}" width="${l.r[2] * K}" height="${l.r[3] * K}" style="fill:${ic(l.item)}66"/>`).join('')}
      ${s.stubs.map(t => `<line class="fl-stub" x1="${X(t.a[0])}" y1="${Y(t.a[1])}" x2="${X(t.b[0])}" y2="${Y(t.b[1])}" style="stroke:${ic(t.item)}"/>`).join('')}
      ${s.machines.map(mc => `<rect x="${X(mc.r[0])}" y="${Y(mc.r[1])}" width="${mc.r[2] * K}" height="${mc.r[3] * K}" rx="2" style="fill:${c}33;stroke:${c}"/>${
        mc.r[2] * K > 30 && mc.r[3] * K > 16 ? `<text class="fl-mr" x="${X(mc.r[0] + mc.r[2] / 2)}" y="${Y(mc.r[1] + mc.r[3] / 2) + 3}" text-anchor="middle">${num(perOut)}/m</text>` : ''}`).join('')}
      ${s.splitters.map(sp => `<rect class="fl-split" x="${X(sp.at[0]) - 4}" y="${Y(sp.at[1]) - 4}" width="8" height="8" transform="rotate(45 ${X(sp.at[0])} ${Y(sp.at[1])})"><title>Where a group starts: fed from the early split</title></rect>`).join('')}
      <text class="fl-bt" x="${X(s.box[0]) + 4}" y="${Y(s.box[1]) - 4}">${esc(rname(s.f))} · ${b.count} × ${esc(MABBR[s.f.machine] || s.f.machine)}${
        s.sizes.length > 1 ? ` · ${s.sizes.join('+')}` : ''}${b.sushi ? ' · sushi in' : ''}${fills.length ? ` · fills ${secs(slow)}` : ''}${over ? ' ⚠' : ''}</text></g>`;
  });
  // belts: shared runs, as wide as how many belts they take; mergers and splitters where they join and part
  F.ends.forEach(e => { g += `<line class="fl-end" x1="${X(e.pts[0][0])}" y1="${Y(e.pts[0][1])}" x2="${X(e.pts[1][0])}" y2="${Y(e.pts[1][1])}" style="stroke:${col(e.key, e.item)}"/>`; });
  F.runs.forEach((r, i) => {
    g += `<polyline class="fl-r ${r.key.startsWith('sushi:') ? 'sushi' : ''}" data-r="${i}" points="${r.pts.map(pt).join(' ')}"
      style="stroke:${col(r.key, [...r.items][0])};stroke-width:${Math.min(7, 1.5 + 1.2 * r.cr.n)}px${r.cr.over ? ';stroke-dasharray:6 3' : ''}"/>`;
  });
  F.junctions.forEach(j => { g += `<circle class="fl-j ${j.kind}" cx="${X(j.at[0])}" cy="${Y(j.at[1])}" r="4"><title>${j.kind === 'merge' ? 'A merger: belts of it join here' : 'A splitter: it parts here'}</title></circle>`; });
  F.crossings.forEach(c => { g += `<path class="fl-x" d="M${X(c[0]) - 3} ${Y(c[1]) - 3}L${X(c[0]) + 3} ${Y(c[1]) + 3}M${X(c[0]) + 3} ${Y(c[1]) - 3}L${X(c[0]) - 3} ${Y(c[1]) + 3}"><title>Two belts cross: one goes over (a lift or an overpass)</title></path>`; });
  P.lifts.forEach((l, li) => {
    const lo = Math.min(l.from, l.to), hi = Math.max(l.from, l.to);
    if (CUR < lo || CUR > hi) return;
    const up = l.to > l.from, through = CUR !== l.from && CUR !== l.to;
    g += `<g class="fl-lift ${through ? 'through' : ''}" data-l="${li}"><rect x="${X(l.at[0]) - 7}" y="${Y(l.at[1]) - 7}" width="14" height="14" rx="3"/>
      <text x="${X(l.at[0])}" y="${Y(l.at[1]) + 4}" text-anchor="middle">${through ? '⇅' : (CUR === l.from) === up ? '↑' : '↓'}</text></g>`;
  });
  if (CUR === 0) {
    g += `<g class="fl-dock"><rect x="${X(0) - 26}" y="${Y(Dm / 2) - 10}" width="24" height="20" rx="3"/><text x="${X(0) - 14}" y="${Y(Dm / 2) + 4}" text-anchor="middle">IN</text></g>
      <g class="fl-dock"><rect x="${X(Wm) + 2}" y="${Y(Dm / 2) - 10}" width="30" height="20" rx="3"/><text x="${X(Wm) + 17}" y="${Y(Dm / 2) + 4}" text-anchor="middle">OUT</text></g>`;
  }
  const svg = $('fl-svg');
  svg.setAttribute('width', 2 * pad + Wm * K + 40); svg.setAttribute('height', 2 * pad + Dm * K);
  svg.innerHTML = g;
  // the summary
  const H = P.heights.reduce((a, h) => a + (h ? h + BELT_LAYER : BELT_LAYER), 0) - BELT_LAYER;
  const missing = lines().reduce((a, f) => a + Math.max(0, f.machines_final - placed(f.recipe_key)), 0);
  const metres = P.floors.reduce((a, x) => a + x.metres, 0), crossings = P.floors.reduce((a, x) => a + x.crossings.length, 0);
  const slow = L.blocks.filter(b => lineOf(b.line)).flatMap(b => shape(b).ins.filter(it => !FLUIDS.has(it)).map(it => manifold(b, it)?.now?.t || 0));
  const slowest = Math.max(0, ...slow), late = L.fill_limit ? slow.filter(t => t > L.fill_limit).length : 0;
  $('fl-sum').innerHTML = `— ${L.floors.length} floor${L.floors.length > 1 ? 's' : ''}, ${L.floors.reduce((a, f) => a + f.w * f.d, 0)} foundations,
    about ${Math.round(Math.max(0, H))} m tall · ${Math.round(metres)} m of belt, ${P.lifts.length} lift${P.lifts.length === 1 ? '' : 's'}
    ${crossings ? `· ${crossings} crossing${crossings > 1 ? 's' : ''}` : ''}${slow.length ? ` · the slowest manifold fills in ${secs(slowest)}` : ''}
    ${late ? `· <span class="n-warn">${late} over ${L.fill_limit} s</span>` : ''}
    ${missing ? `· <span class="n-warn">${missing} machine${missing > 1 ? 's' : ''} not placed</span>` : ''}${P.bad.size ? ` · <span class="n-warn">${P.bad.size} block${P.bad.size > 1 ? 's' : ''} off the floor or overlapping</span>` : ''}`;
  inspector();
}

// The block picked: its machines and their rates, each manifold (how long to
// fill, how to split it), its belts out, sushi or dedicated — and the controls
function inspector() {
  const el = $('fl-insp'), L = layout();
  if (!SEL || !L.blocks.includes(SEL)) { el.innerHTML = '<p class="n-hint" style="margin-top:12px">Click a block for its machines and manifolds; drag to move it. Ctrl + wheel: zoom.</p>'; return; }
  const f = lineOf(SEL.line);
  if (!f) {
    el.innerHTML = `<div class="n-sent-t" style="margin-top:12px">Not in the plan</div><button class="bsm dan" id="fl-del">Remove</button>`;
    $('fl-del').addEventListener('click', () => { L.blocks.splice(L.blocks.indexOf(SEL), 1); SEL = null; changed(); });
    return;
  }
  const s = shape(SEL), N = f.machines_final, n = SEL.count;
  const clock = f.layout?.length ? f.layout.map(g => `${g.count} × ${num(g.clock_pct)}%`).join(' + ') : `${num(f.clock_pct ?? 100)}%`;
  const rateRows = (o, dir) => Object.entries(o || {}).map(([it, r]) => `<div class="fl-rate"><i class="bs-c" style="background:${itemColor(it, FLUIDS.has(it))}"></i>${dir} ${esc(itemName(it))}
    <b>${num(r / N)}</b>/min each · <b>${num(r / N * n)}</b> here</div>`).join('');
  // each input's manifold
  const lim = L.fill_limit;
  const mfHTML = s.ins.map(it => manifold(SEL, it)).filter(Boolean).map(m => {
    const g = SEL.groups || 1, needBelts = m.cr.n;
    if (m.fluid) return `<div class="fl-mf"><b>${esc(itemName(m.item))}</b> ${num(m.rate)}/min on ${m.cr.label}. A pipe manifold fills as the fluid comes; mind the head lift going up.</div>`;
    const t = m.now.t;
    return `<div class="fl-mf"><b>${esc(itemName(m.item))}</b> ${num(m.rate)}/min on ${m.cr.label}${needBelts > 1 ? ` — more than one belt: feed it in at least ${needBelts} groups, a belt each` : ''}
      <div>${m.sizes.length > 1 ? `In ${m.sizes.length} groups (${m.sizes.join(' + ')}), an early split feeding each` : `One manifold of ${n}`}:
        every machine at 100% after <b class="${lim && t > lim ? 'n-warn' : ''}">${secs(t)}</b>${isFinite(t) ? '' : ` — the belt brings ${num(m.now.short)}/min too little`}
        <span class="n-hint">(each takes a stack of ${m.hold} first; the first runs after ${secs(m.now.first || 0)})</span></div>
      ${m.best ? `<div class="fl-sug">Split it early: ${m.best.splitters} splitter${m.best.splitters > 1 ? 's' : ''} into <b>${m.best.k} groups</b> of ${[...new Set(m.best.sizes)].join(' / ')}
        — fills in <b>${secs(m.best.t)}</b>${m.best.even ? ', the shares exactly equal' : ' (uneven: still levels out — the smaller group backs up, the splitter sends the rest on)'}
        <button class="bsm act" data-groups="${Math.max(m.best.k, needBelts)}">Use ${Math.max(m.best.k, needBelts)} groups</button></div>`
        : needBelts > g ? `<div class="fl-sug">Feed it in ${needBelts} groups, a belt each <button class="bsm act" data-groups="${needBelts}">Use ${needBelts} groups</button></div>`
        : lim && t > lim ? noSplit(m) : ''}</div>`;
  }).join('');
  // No grouping gets there: a machine on an uneven share banks a stack first;
  // only an exact split (2s and 3s) skips that, so name the nearest machine count that splits so
  function noSplit(m) {
    let k = m.n; while (!evenSplit(k)) k++;
    const fs = evenSplit(k), spl = fs.reduce((a, _, i) => a + fs.slice(0, i).reduce((p, x) => p * x, 1), 0);
    const bank = m.hold / m.per;
    return `<div class="fl-sug n-warn">No grouping of ${m.n} fills within ${secs(lim)}: a machine on an uneven share first banks a stack of ${m.hold}
      (${secs(bank * 60)} of its own use). An exact split skips that — ${k} machine${k > 1 ? 's' : ''}${k > m.n ? ` at ${num(m.n / k * 100)}%` : ''},
      fed by ${spl} splitter${spl > 1 ? 's' : ''} (${fs.map(x => '1→' + x).join(', then ')}), all run at once${k > m.n ? '; or a higher limit' : ''}.</div>`;
  }
  // outputs: the collector's belt, how mergers share it, byproducts
  const outHTML = s.outs.map((it, j) => {
    const r = f.outputs[it] / N * n, cr = carrier(it, r), pct = r / (cr.cap || Infinity) * 100;
    const taken = lines().some(g => g !== f && (g.inputs || {})[it] > 0);
    return `<div class="fl-mf"><b>${esc(itemName(it))}</b> out ${num(r)}/min on ${cr.label}${cr.n > 1 ? ` — split the collector: ${cr.n} belts` : ` (${Math.round(pct)}% of it)`}.
      ${cr.n === 1 && pct > 99.9 ? 'Exactly full: each merger along it gives the belt and the machine equal turns — it keeps up, with nothing to spare.'
        : cr.n === 1 ? 'Under a full belt the mergers along it never hold a machine back.' : ''}
      ${j > 0 && !taken ? '<span class="n-warn">A byproduct nothing here takes: send it OUT (a sink or storage) — backed up, it stops the machines.</span>' : ''}</div>`;
  }).join('');
  // sushi or dedicated
  const solids = s.ins.filter(it => !FLUIDS.has(it)), tot = solids.reduce((a, it) => a + f.inputs[it] / N * n, 0), crT = solids.length ? carrier(solids[0], tot) : null;
  const sushiHTML = solids.length < 2 ? '' : crT.n === 1
    ? `<div class="fl-mf"><b>Sushi or dedicated?</b> Its ${solids.length} items together are ${num(tot)}/min — one ${crT.label}.
        ${SEL.sushi ? 'On one sushi belt: at the block a <b>Programmable Splitter</b> sorts each item onto its lane; end each lane with a <b>Smart Splitter</b> (Overflow → an AWESOME Sink) so one item backing up can\'t stall the belt.'
          : 'One sushi belt would do — fewer belts to bring, sorted at the block by a Programmable Splitter. Dedicated belts never jam on a mix.'}
        <label class="fl-in"><input type="checkbox" id="fl-sushi" ${SEL.sushi ? 'checked' : ''}/> Sushi belt in</label></div>`
    : `<div class="fl-mf"><b>Dedicated belts</b>: its items together are ${num(tot)}/min, more than one belt — a belt each.</div>`;
  el.innerHTML = `<div class="n-sent-t" style="margin-top:12px">${esc(rname(f))}</div>
    <div class="n-hint">${n} of ${N} × ${esc(f.machine.replace(/_/g, ' '))} at ${clock} · ${Math.round(s.W)} × ${Math.round(s.D)} m, ${s.rows} row${s.rows > 1 ? 's' : ''}</div>
    ${rateRows(f.inputs, '←')}${rateRows(f.outputs, '→')}
    <label class="fl-in">Machines <input type="number" id="fl-n" min="1" max="${N}" value="${n}"/> of ${N}</label>
    <label class="fl-in">To a row <input type="number" id="fl-c" min="1" value="${s.cols}"/></label>
    <label class="fl-in" title="An early split: each group its own manifold">Groups <input type="number" id="fl-g" min="1" max="${n}" value="${SEL.groups || 1}"/></label>
    ${mfHTML}${outHTML}${sushiHTML}
    <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px"><button class="bsm" id="fl-rot" title="A quarter turn (R)">⟳ Turn</button>
      <select id="fl-mv">${L.floors.map((_, i) => `<option value="${i}" ${i === SEL.floor ? 'selected' : ''}>Floor ${i + 1}</option>`).join('')}</select>
      <button class="bsm dan" id="fl-del" title="Take it off (Delete)">Remove</button></div>`;
  $('fl-n').addEventListener('change', e => { SEL.count = Math.max(1, Math.min(N, +e.target.value || 1)); changed(); });
  $('fl-c').addEventListener('change', e => { SEL.cols = Math.max(1, +e.target.value || 1); changed(); });
  $('fl-g').addEventListener('change', e => { SEL.groups = Math.max(1, Math.min(SEL.count, +e.target.value || 1)); changed(); });
  el.querySelectorAll('[data-groups]').forEach(bt => bt.addEventListener('click', () => { SEL.groups = Math.min(SEL.count, +bt.dataset.groups); changed(); }));
  $('fl-sushi')?.addEventListener('change', e => { SEL.sushi = e.target.checked; changed(); });
  $('fl-rot').addEventListener('click', () => { SEL.rot = ((SEL.rot || 0) + 1) % 4; changed(); });
  $('fl-mv').addEventListener('change', e => { SEL.floor = +e.target.value; CUR = SEL.floor; changed(); });
  $('fl-del').addEventListener('click', () => { L.blocks.splice(L.blocks.indexOf(SEL), 1); SEL = null; changed(); });
}

function wire(m) {
  $('fl-x').addEventListener('click', close);
  m.addEventListener('mousedown', e => { if (e.target === m) close(); });
  $('fl-tabs').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) { CUR = +b.dataset.f; SEL = null; draw(); } });
  $('fl-add').addEventListener('click', () => { const L = layout(); L.floors.push({ ...L.floors[L.floors.length - 1] }); CUR = L.floors.length - 1; changed(); });
  ['fl-w', 'fl-d'].forEach(id => $(id).addEventListener('change', e => {
    const fl = layout().floors[CUR];
    fl[id === 'fl-w' ? 'w' : 'd'] = Math.max(1, Math.min(60, Math.round(+e.target.value || 1)));
    changed();
  }));
  $('fl-lim').addEventListener('change', e => {
    const v = Math.max(0, +e.target.value || 0);
    if (v) layout().fill_limit = v; else delete layout().fill_limit;
    changed();
  });
  $('fl-auto').addEventListener('click', () => { autoLay(); changed(); });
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
  const at = e => { const r = $('fl-svg').getBoundingClientRect(); return [(e.clientX - r.left - 30) / K, (e.clientY - r.top - 30) / K]; };
  view.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/x-line')) e.preventDefault(); });
  view.addEventListener('drop', e => {
    const key = e.dataTransfer.getData('text/x-line'), f = lineOf(key);
    if (!f) return;
    e.preventDefault();
    const [x, y] = at(e), left = f.machines_final - placed(key);
    const b = { id: nextId(), line: key, floor: CUR, x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)), count: Math.max(1, left), rot: 0 };
    b.cols = autoCols(f, b.count);
    const sh = shape(b), fl = layout().floors[CUR];               // kept on the floor where it can be
    b.x = Math.max(0, Math.min(b.x, Math.floor(fl.w * FOUND - sh.W)));
    b.y = Math.max(0, Math.min(b.y, Math.floor(fl.d * FOUND - sh.D)));
    layout().blocks.push(b);
    SEL = b;
    changed();
  });
  // a block: click picks it, drag moves it (1 m steps)
  $('fl-svg').addEventListener('mousedown', e => {
    const g = e.target.closest('[data-b]');
    if (!g) { if (SEL) { SEL = null; draw(); } return; }
    e.preventDefault();
    const b = layout().blocks[+g.dataset.b];
    SEL = b;
    const [x0, y0] = at(e), bx = b.x, by = b.y;
    let moved = false;
    const move = ev => {
      const [x, y] = at(ev);
      const nx = Math.round(bx + x - x0), ny = Math.round(by + y - y0);
      if (nx === b.x && ny === b.y) return;
      b.x = nx; b.y = ny; moved = true;
      draw();
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      if (moved) changed(); else draw();
    };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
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
    const n = r ? P.floors[CUR].runs[+r.dataset.r] : P.lifts[+l.dataset.l];
    if (!n) return;
    const items = [...n.items].map(itemName).map(esc).join(' + '), ways = [...new Set([...n.legs].map(g => `${who(g.from)} → ${who(g.to)}`))];
    tip.innerHTML = `<b>${n.key.startsWith('sushi:') ? `Sushi: ${items}` : items} ${num(n.rate)}/min</b><br>${n.cr.label}${
      r ? ` · ${n.end - n.start + 1} m` : `<br><span>a lift, floor ${n.from + 1} → ${n.to + 1}</span>`}<br><span>${ways.slice(0, 4).join('<br>')}${ways.length > 4 ? `<br>+${ways.length - 4} more` : ''}</span>`;
    const vr = view.getBoundingClientRect();
    tip.style.display = 'block'; tip.style.left = `${e.clientX - vr.left + view.scrollLeft + 12}px`; tip.style.top = `${e.clientY - vr.top + view.scrollTop + 12}px`;
  });
  window.addEventListener('keydown', e => {
    if (!m.classList.contains('show') || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName) || !SEL) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); layout().blocks.splice(layout().blocks.indexOf(SEL), 1); SEL = null; changed(); }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); SEL.rot = ((SEL.rot || 0) + 1) % 4; changed(); }
    else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const d = e.shiftKey ? FOUND : 1;
      if (e.key === 'ArrowLeft') SEL.x -= d; else if (e.key === 'ArrowRight') SEL.x += d; else if (e.key === 'ArrowUp') SEL.y -= d; else SEL.y += d;
      changed();
    }
  });
  document.addEventListener('factory-restored', () => { SEL = null; draw(); });
}
