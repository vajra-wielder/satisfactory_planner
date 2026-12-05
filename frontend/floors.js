/**
 * floors.js — the floor planner: the plan's lines dropped onto floors.
 *
 * Each line placed is a block of its machines at their real footprint, in
 * rows: a belt lane in front of each row (what comes in, split along it) and
 * one behind (what goes out, merged), a metre between machines. Drop a line on
 * a floor, drag it about (1 m steps), rotate it, set how many of its machines
 * this block holds and how many to a row; drop it again — on this floor or
 * another — for the rest. What isn't placed shows in the list.
 *
 * Routing: what each block takes comes from the blocks that make it (shared by
 * how many machines each holds), else from the IN dock at the ground floor's
 * edge; what's left over goes to the OUT dock. On a floor a belt goes round the
 * machines (A* on a 1 m grid, turns cost a little); between floors it rises in
 * a lift where it leaves its block and runs on from there. Each route says how
 * many belts (or pipes) at your tier it takes.
 *
 * Space: each floor's size in foundations (8 m), what's placed outside it or
 * on top of another block in red, the height (each floor its tallest machine
 * plus a belt layer). Saved with the factory (SC.floor_layout) — undo and
 * saving by itself work as for any edit; it never makes it solve again.
 */
import { RESULT, SC, itemName, FLUIDS, MACHINE_SIZE, mCol, MABBR } from './state.js';
import { itemColor } from './geometry.js';
import { carrier, ordered, rname } from './ui.js';

const FOUND = 8, GAP = 1, LANE = 2, EDGE = 1, BELT_LAYER = 4;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = v => (Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : +v.toFixed(2)).toLocaleString();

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

// A block's shape: its size (m, as placed) and its machines, lanes and ports in floor metres
export function shape(b) {
  const f = lineOf(b.line);
  const [w, l, h] = MACHINE_SIZE[f?.machine] || [8, 8, 8];
  const n = Math.max(1, b.count), cols = Math.max(1, Math.min(n, b.cols || autoCols(f, n)));
  const rows = Math.ceil(n / cols);
  const W = 2 * EDGE + cols * w + (cols - 1) * GAP, D = rows * (l + 2 * LANE);
  // local (unrotated) → floor: turned a quarter clockwise per rot
  const rot = ((b.rot || 0) % 4 + 4) % 4;
  const tf = (x, y) => {
    let p = [x, y];
    for (let i = 0; i < rot; i++) p = [(i % 2 ? W : D) - p[1], p[0]];
    return [b.x + p[0], b.y + p[1]];
  };
  const rect = (x, y, rw, rh) => { const a = tf(x, y), c = tf(x + rw, y + rh); return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.abs(c[0] - a[0]), Math.abs(c[1] - a[1])]; };
  const machines = [], lanes = [];
  for (let r = 0; r < rows; r++) {
    const y0 = r * (l + 2 * LANE), inRow = Math.min(cols, n - r * cols);
    lanes.push({ dir: 'in', r: rect(EDGE, y0 + LANE * 0.25, inRow * w + (inRow - 1) * GAP, LANE * 0.5) });
    lanes.push({ dir: 'out', r: rect(EDGE, y0 + LANE + l + LANE * 0.25, inRow * w + (inRow - 1) * GAP, LANE * 0.5) });
    for (let c = 0; c < inRow; c++) machines.push(rect(EDGE + c * (w + GAP), y0 + LANE, w, l));
  }
  const box = rect(0, 0, W, D);
  return { f, w, l, h, W: box[2], D: box[3], box, machines, lanes, cols, rows,
           in: tf(0, LANE / 2), out: tf(W, D - LANE / 2) };
}
// How many to a row by itself: as many as fit the floor's width
function autoCols(f, n) {
  const fl = layout().floors[CUR] || { w: 12 };
  const w = (MACHINE_SIZE[f?.machine] || [8])[0];
  return Math.max(1, Math.min(n, Math.floor((fl.w * FOUND - 2 * EDGE + GAP) / (w + GAP))));
}

// ── Routing ──
// Every belt a block needs: [{from, to, item, rate, floorFrom, floorTo, a: [x, y], b: [x, y]}]
function nets() {
  const L = layout(), blocks = L.blocks.filter(b => lineOf(b.line)), out = [];
  const sh = new Map(blocks.map(b => [b, shape(b)]));
  const dockIn = () => [0, (L.floors[0].d * FOUND) / 2], dockOut = () => [L.floors[0].w * FOUND, (L.floors[0].d * FOUND) / 2];
  const byLine = {};
  blocks.forEach(b => (byLine[b.line] = byLine[b.line] || []).push(b));
  const share = bs => { const t = bs.reduce((a, b) => a + b.count, 0) || 1; return bs.map(b => [b, b.count / t]); };
  const flows = lines(), made = {};
  flows.forEach(f => Object.entries(f.outputs || {}).forEach(([it, r]) => { (made[it] = made[it] || []).push([f, r]); }));
  const used = {};
  flows.forEach(f => Object.entries(f.inputs || {}).forEach(([it, r]) => { used[it] = (used[it] || 0) + r; }));
  flows.forEach(f => {
    const takers = share(byLine[f.recipe_key] || []);
    if (!takers.length) return;
    Object.entries(f.inputs || {}).forEach(([it, rate]) => {
      const makers = (made[it] || []).filter(([g]) => g !== f);
      const madeTot = makers.reduce((a, [, r]) => a + r, 0);
      // from the makers, shared by what each makes; the rest from outside
      const fromMakers = Math.min(rate, madeTot * (rate / Math.max(used[it] || rate, 1e-9)));
      takers.forEach(([c, sc]) => {
        makers.forEach(([g, r]) => share(byLine[g.recipe_key] || []).forEach(([p, sp]) => {
          const v = fromMakers * (r / (madeTot || 1)) * sc * sp;
          if (v > 1e-6) out.push({ item: it, rate: v, from: p, to: c, floorFrom: p.floor, floorTo: c.floor, a: sh.get(p).out, b: sh.get(c).in });
        }));
        // made by a line not placed yet, or not made here: through the IN dock
        const placedShare = makers.reduce((a, [g, r]) => a + ((byLine[g.recipe_key] || []).length ? r : 0), 0) / (madeTot || 1);
        const outside = (rate - fromMakers + fromMakers * (1 - placedShare)) * sc;
        if (outside > 1e-6) out.push({ item: it, rate: outside, from: 'IN', to: c, floorFrom: 0, floorTo: c.floor, a: dockIn(), b: sh.get(c).in });
      });
    });
    // what it makes that no line here takes: to the OUT dock
    Object.entries(f.outputs || {}).forEach(([it, rate]) => {
      const left = rate - Math.min(rate, (used[it] || 0) * rate / Math.max(made[it].reduce((a, [, r]) => a + r, 0), 1e-9));
      if (left > 1e-6) takers.forEach(([p, sp]) => out.push({ item: it, rate: left * sp, from: p, to: 'OUT', floorFrom: p.floor, floorTo: 0, a: sh.get(p).out, b: dockOut() }));
    });
  });
  return { nets: out, sh };
}

// A* on a 1 m grid round the machines (lanes can be crossed, at a cost);
// four ways, a turn costs a little more. Returns [[x, y], …] in metres, or null.
function route(fl, sh, floor, a, b) {
  const W = Math.max(1, Math.ceil(fl.w * FOUND)), D = Math.max(1, Math.ceil(fl.d * FOUND));
  const cost = grid(fl, sh, floor, W, D);
  const cell = p => [Math.min(W - 1, Math.max(0, Math.floor(p[0]))), Math.min(D - 1, Math.max(0, Math.floor(p[1])))];
  const [sx, sy] = cell(a), [tx, ty] = cell(b);
  const S = sy * W + sx, T = ty * W + tx, DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  const best = new Float32Array(W * D * 4).fill(Infinity), from = new Int32Array(W * D * 4).fill(-1);
  const heap = [];
  const push = (f, s) => { heap.push([f, s]); let i = heap.length - 1; while (i) { const q = (i - 1) >> 1; if (heap[q][0] <= heap[i][0]) break; [heap[q], heap[i]] = [heap[i], heap[q]]; i = q; } };
  const pop = () => { const t = heap[0], e = heap.pop(); if (heap.length) { heap[0] = e; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
  for (let d = 0; d < 4; d++) { best[S * 4 + d] = 0; push(Math.abs(sx - tx) + Math.abs(sy - ty), S * 4 + d); }
  let end = -1, n = 0;
  while (heap.length && n++ < 300000) {
    const [, s] = pop(), c = s >> 2, d = s & 3;
    if (c === T) { end = s; break; }
    const x = c % W, y = (c / W) | 0;
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const nx = x + DIRS[nd][0], ny = y + DIRS[nd][1];
      if (nx < 0 || ny < 0 || nx >= W || ny >= D) continue;
      const nc = ny * W + nx, step = nc === T || nc === S ? 1 : cost[nc];
      if (!isFinite(step)) continue;
      const g = best[s] + step + (nd !== d ? 2 : 0), ns = nc * 4 + nd;
      if (g < best[ns]) { best[ns] = g; from[ns] = s; push(g + Math.abs(nx - tx) + Math.abs(ny - ty), ns); }
    }
  }
  if (end < 0) return null;
  const pts = [];
  for (let s = end; s >= 0; s = from[s]) { const c = s >> 2; pts.push([c % W + 0.5, ((c / W) | 0) + 0.5]); if (from[s] < 0) break; }
  pts.reverse();
  // straight runs as one segment
  const out = [a];
  for (let i = 1; i < pts.length - 1; i++) {
    const [p, q, r] = [pts[i - 1], pts[i], pts[i + 1]];
    if ((q[0] - p[0]) * (r[1] - q[1]) !== (q[1] - p[1]) * (r[0] - q[0])) out.push(q);
  }
  out.push(b);
  return out;
}
const GRIDS = new Map();
function grid(fl, sh, floor, W, D) {
  const key = `${floor}|${W}|${D}|${[...sh].filter(([b]) => b.floor === floor).map(([b]) => `${b.id}:${b.x},${b.y},${b.rot},${b.count},${b.cols}`).join(';')}`;
  if (GRIDS.has(key)) return GRIDS.get(key);
  const c = new Float32Array(W * D).fill(1);
  const mark = (r, v) => {
    for (let y = Math.max(0, Math.floor(r[1])); y < Math.min(D, Math.ceil(r[1] + r[3])); y++)
      for (let x = Math.max(0, Math.floor(r[0])); x < Math.min(W, Math.ceil(r[0] + r[2])); x++) c[y * W + x] = Math.max(c[y * W + x], v);
  };
  sh.forEach((s, b) => { if (b.floor !== floor) return; s.lanes.forEach(l => mark(l.r, 4)); s.machines.forEach(m => mark(m, Infinity)); });
  if (GRIDS.size > 40) GRIDS.clear();
  GRIDS.set(key, c);
  return c;
}

// Everything a floor shows: its blocks, routes (with lifts where they change floor), docks, problems
export function plan() {
  const L = layout(), { nets: ns, sh } = nets(), routes = [], lifts = [];
  ns.forEach(n => {
    const cr = carrier(n.item, n.rate);
    const leg = (floor, a, b) => {
      const fl = L.floors[floor];
      if (!fl) return;
      routes.push({ ...n, floor, cr, pts: route(fl, sh, floor, a, b) || [a, b] });
    };
    if (n.floorFrom === n.floorTo) leg(n.floorFrom, n.a, n.b);
    else {                                            // up (or down) where it leaves, then on
      lifts.push({ ...n, at: n.a, cr });
      leg(n.floorTo, n.a, n.b);
    }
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
  return { L, sh, routes, lifts, bad, heights };
}

// ── Laying it out by itself ──
// What isn't placed: line by line in build order, a block each, row after row
// down the floors from the top; a floor that's full makes the next one
export function autoLay() {
  const L = layout();
  let floor = 0, y = 0;
  const used = L.blocks.filter(b => b.floor === floor).map(b => shape(b).box);
  if (used.length) y = Math.max(...used.map(r => r[1] + r[3])) + 1;
  lines().forEach(f => {
    const left = f.machines_final - placed(f.recipe_key);
    if (left <= 0) return;
    const b = { id: nextId(), line: f.recipe_key, floor, x: 1, y, count: left, rot: 0 };
    b.cols = autoCols(f, left);
    let s = shape(b);
    if (y + s.D > L.floors[floor].d * FOUND && y > 0) {
      floor++; y = 0;
      if (!L.floors[floor]) L.floors.push({ ...L.floors[floor - 1] });
      Object.assign(b, { floor, y: 0 });
      s = shape(b);
    }
    L.blocks.push(b);
    y += s.D + 1;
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

function draw() {
  const m = $('fl-modal');
  if (!m?.classList.contains('show')) return;
  if (!lines().length) { $('fl-lines').innerHTML = '<p class="n-hint">Solve first: the plan\'s lines are what you place.</p>'; $('fl-svg').innerHTML = ''; return; }
  const P = plan(), L = P.L;
  CUR = Math.min(CUR, L.floors.length - 1);
  const fl = L.floors[CUR];
  // the list: each line, how many of its machines are placed
  $('fl-lines').innerHTML = lines().map(f => {
    const c = mCol(f.machine), p = placed(f.recipe_key), n = f.machines_final;
    return `<div class="fl-line ${p >= n ? 'done' : ''}" draggable="true" data-line="${esc(f.recipe_key)}">
      <span class="rl-m" style="background:${c}22;color:${c};border:1px solid ${c}44">${MABBR[f.machine] || f.machine}</span>
      <span class="fl-ln">${esc(rname(f))}</span><b class="${p > n ? 'n-warn' : ''}">${p}/${n}</b></div>`;
  }).join('') + (L.blocks.some(b => !lineOf(b.line)) ? '<p class="n-warn">Some blocks are of lines this plan no longer runs — red, Remove them.</p>' : '');
  // floors
  $('fl-tabs').innerHTML = L.floors.map((_, i) => `<button type="button" data-f="${i}" class="${i === CUR ? 'on' : ''}">Floor ${i + 1}</button>`).join('');
  $('fl-w').value = fl.w; $('fl-d').value = fl.d;
  // the floor
  const Wm = fl.w * FOUND, Dm = fl.d * FOUND, pad = 30;
  const X = v => pad + v * K, Y = v => pad + v * K;
  let g = `<rect class="fl-floor" x="${X(0)}" y="${Y(0)}" width="${Wm * K}" height="${Dm * K}"/>`;
  for (let x = 0; x <= Wm + 1e-6; x += FOUND) g += `<line class="fl-g" x1="${X(x)}" y1="${Y(0)}" x2="${X(x)}" y2="${Y(Dm)}"/>`;
  for (let y = 0; y <= Dm + 1e-6; y += FOUND) g += `<line class="fl-g" x1="${X(0)}" y1="${Y(y)}" x2="${X(Wm)}" y2="${Y(y)}"/>`;
  // routes under the blocks' labels
  P.routes.filter(r => r.floor === CUR).forEach((r, i) => {
    const wpx = Math.min(6, 1.5 + r.cr.n);
    g += `<polyline class="fl-r" data-r="${P.routes.indexOf(r)}" points="${r.pts.map(p => `${X(p[0])},${Y(p[1])}`).join(' ')}"
      style="stroke:${itemColor(r.item, FLUIDS.has(r.item))};stroke-width:${wpx}px${r.cr.over ? ';stroke-dasharray:6 3' : ''}"/>`;
  });
  L.blocks.forEach((b, bi) => {
    if (b.floor !== CUR) return;
    const s = P.sh.get(b);
    if (!s) {                                        // a line the plan no longer runs
      g += `<g class="fl-b gone" data-b="${bi}"><rect x="${X(b.x)}" y="${Y(b.y)}" width="${8 * K}" height="${8 * K}"/><text x="${X(b.x) + 4}" y="${Y(b.y) + 14}">not in the plan</text></g>`;
      return;
    }
    const c = mCol(s.f.machine), bad = P.bad.has(b);
    g += `<g class="fl-b ${bad ? 'bad' : ''} ${SEL === b ? 'sel' : ''}" data-b="${bi}">
      <rect class="fl-bb" x="${X(s.box[0])}" y="${Y(s.box[1])}" width="${s.box[2] * K}" height="${s.box[3] * K}"/>
      ${s.lanes.map(l => `<rect class="fl-lane ${l.dir}" x="${X(l.r[0])}" y="${Y(l.r[1])}" width="${l.r[2] * K}" height="${l.r[3] * K}"/>`).join('')}
      ${s.machines.map(r => `<rect x="${X(r[0])}" y="${Y(r[1])}" width="${r[2] * K}" height="${r[3] * K}" rx="2" style="fill:${c}33;stroke:${c}"/>`).join('')}
      <text class="fl-bt" x="${X(s.box[0]) + 4}" y="${Y(s.box[1]) - 4}">${esc(rname(s.f))} · ${b.count} × ${esc(MABBR[s.f.machine] || s.f.machine)}</text>
      <circle class="fl-port in" cx="${X(s.in[0])}" cy="${Y(s.in[1])}" r="3.5"/><circle class="fl-port out" cx="${X(s.out[0])}" cy="${Y(s.out[1])}" r="3.5"/></g>`;
  });
  // lifts: on the floor they leave and the floor they reach
  P.lifts.filter(l => l.floorFrom === CUR || l.floorTo === CUR).forEach(l => {
    const up = l.floorTo > l.floorFrom, here = l.floorFrom === CUR;
    g += `<g class="fl-lift" data-l="${P.lifts.indexOf(l)}"><rect x="${X(l.at[0]) - 7}" y="${Y(l.at[1]) - 7}" width="14" height="14" rx="3"/>
      <text x="${X(l.at[0])}" y="${Y(l.at[1]) + 4}" text-anchor="middle">${here === up ? '↑' : '↓'}</text></g>`;
  });
  if (CUR === 0) {
    g += `<g class="fl-dock"><rect x="${X(0) - 26}" y="${Y(Dm / 2) - 10}" width="24" height="20" rx="3"/><text x="${X(0) - 14}" y="${Y(Dm / 2) + 4}" text-anchor="middle">IN</text></g>
      <g class="fl-dock"><rect x="${X(Wm) + 2}" y="${Y(Dm / 2) - 10}" width="30" height="20" rx="3"/><text x="${X(Wm) + 17}" y="${Y(Dm / 2) + 4}" text-anchor="middle">OUT</text></g>`;
  }
  const svg = $('fl-svg');
  svg.setAttribute('width', 2 * pad + Wm * K + 40); svg.setAttribute('height', 2 * pad + Dm * K);
  svg.innerHTML = g;
  // the summary: room, height, belts, what's wrong
  const H = P.heights.reduce((a, h) => a + (h ? h + BELT_LAYER : BELT_LAYER), 0) - BELT_LAYER;
  const missing = lines().reduce((a, f) => a + Math.max(0, f.machines_final - placed(f.recipe_key)), 0);
  const belts = P.routes.reduce((a, r) => a + r.cr.n * len(r.pts), 0);
  $('fl-sum').innerHTML = `— ${L.floors.length} floor${L.floors.length > 1 ? 's' : ''}, ${L.floors.reduce((a, f) => a + f.w * f.d, 0)} foundations,
    about ${Math.round(Math.max(0, H))} m tall · ${Math.round(belts)} m of belt, ${P.lifts.length} lift${P.lifts.length === 1 ? '' : 's'}
    ${missing ? `· <span class="n-warn">${missing} machine${missing > 1 ? 's' : ''} not placed</span>` : ''}${P.bad.size ? ` · <span class="n-warn">${P.bad.size} block${P.bad.size > 1 ? 's' : ''} off the floor or overlapping</span>` : ''}`;
  inspector();
}
const len = pts => pts.slice(1).reduce((a, p, i) => a + Math.abs(p[0] - pts[i][0]) + Math.abs(p[1] - pts[i][1]), 0);

// The block picked: how many machines, how many to a row, turn, floor, remove
function inspector() {
  const el = $('fl-insp'), L = layout();
  if (!SEL || !L.blocks.includes(SEL)) { el.innerHTML = '<p class="n-hint" style="margin-top:12px">Click a block to change it; drag to move it. Wheel: zoom.</p>'; return; }
  const f = lineOf(SEL.line), s = f && shape(SEL);
  el.innerHTML = `<div class="n-sent-t" style="margin-top:12px">${f ? esc(rname(f)) : 'Not in the plan'}</div>
    ${f ? `<label class="fl-in">Machines <input type="number" id="fl-n" min="1" max="${f.machines_final}" value="${SEL.count}"/> of ${f.machines_final}</label>
    <label class="fl-in">To a row <input type="number" id="fl-c" min="1" value="${s.cols}"/></label>
    <div class="n-hint">${Math.round(s.W)} × ${Math.round(s.D)} m, ${s.rows} row${s.rows > 1 ? 's' : ''}</div>
    <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px"><button class="bsm" id="fl-rot" title="A quarter turn (R)">⟳ Turn</button>
      <select id="fl-mv">${L.floors.map((_, i) => `<option value="${i}" ${i === SEL.floor ? 'selected' : ''}>Floor ${i + 1}</option>`).join('')}</select>` : '<div style="display:flex;gap:5px">'}
      <button class="bsm dan" id="fl-del" title="Take it off (Delete)">Remove</button></div>`;
  $('fl-n')?.addEventListener('change', e => { SEL.count = Math.max(1, Math.min(f.machines_final, +e.target.value || 1)); changed(); });
  $('fl-c')?.addEventListener('change', e => { SEL.cols = Math.max(1, +e.target.value || 1); changed(); });
  $('fl-rot')?.addEventListener('click', () => { SEL.rot = ((SEL.rot || 0) + 1) % 4; changed(); });
  $('fl-mv')?.addEventListener('change', e => { SEL.floor = +e.target.value; CUR = SEL.floor; changed(); });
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
    // kept on the floor where it can be
    const sh = shape(b), fl = layout().floors[CUR];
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
    if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    e.preventDefault();
    K = Math.max(1.5, Math.min(20, K * Math.exp(-e.deltaY * 0.0015)));
    draw();
  }, { passive: false });
  // hover: what a belt carries, what a lift lifts
  view.addEventListener('mousemove', e => {
    const tip = $('fl-tip'), r = e.target.closest('[data-r]'), l = e.target.closest('[data-l]');
    if (!r && !l) { tip.style.display = 'none'; return; }
    const P = plan(), n = r ? P.routes[+r.dataset.r] : P.lifts[+l.dataset.l];
    if (!n) return;
    const who = x => (x === 'IN' ? 'IN (from outside)' : x === 'OUT' ? 'OUT' : esc(rname(lineOf(x.line))));
    tip.innerHTML = `<b>${esc(itemName(n.item))} ${num(n.rate)}/min</b><br><span>${who(n.from)} → ${who(n.to)}</span><br>${n.cr.label}${
      l ? `<br><span>a lift, floor ${n.floorFrom + 1} → ${n.floorTo + 1}</span>` : ` · ${Math.round(len(n.pts))} m`}`;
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
  // undone (Ctrl+Z) or another factory opened: draw what's there now
  document.addEventListener('factory-restored', () => { SEL = null; draw(); });
}
