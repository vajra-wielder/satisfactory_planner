/**
 * floor-lay.js — laying the blocks out: what isn't placed yet (Auto-lay), all of it
 * again the best way found (Tidy), the floor size that would hold it on a few
 * floors, and from where the machines stand in your save.
 */
import { FLUIDS, MACHINE_SIZE } from './state.js';
import { carrier, FOUND, onFloor, layout, lines, lineOf, evenable, avgClock, wsum, placed, shape, autoCols, links, DIST, guess, FROZEN, holdSplits, factory, travel, plan } from './floor-plan.js';

// ── Laying it out by itself ──
// What isn't placed: line by line in build order, a block each, down the floor;
// a floor that's full makes the next one…
export function autoLay() {
  const was = FROZEN;
  holdSplits(was || factory());               // the splits held while blocks go down, worked out once after
  try { autoLay0(); } finally { holdSplits(was); }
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
export const nextId = () => 1 + Math.max(0, ...layout().blocks.map(b => b.id || 0));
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
export const tick = () => new Promise(r => setTimeout(r, 0));
export async function tidy(step = () => {}) {
  const L = layout(), f0 = { w: L.floors[0].w, d: L.floors[0].d };
  // the splits held while blocks are cut to fit (each cut would work the whole start-up out again)
  holdSplits(factory());
  try { cutToFit(L, f0); } finally { holdSplits(null); }
  const bs = L.blocks.filter(b => lineOf(b.line) && !b.pin);
  if (!bs.length) return;
  holdSplits(factory());                      // the splits, once: where the blocks go barely changes them
  try { await lay(L, f0, bs, step); } finally { holdSplits(null); }
  onFloor(0);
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
  const startT = () => { holdSplits(null); try { return factory(held.budget); } finally { holdSplits(held); } };   // the splits held; what's loaded by hand worked out for where the blocks stand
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
export function roomier() {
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

// ── From where the machines stand in your save ──
// machines [{line, m, x, y, z, yaw}] (map metres) → floors on L, and pinned blocks
export function layoutFrom(ms, L) {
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
