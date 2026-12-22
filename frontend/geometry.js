/**
 * geometry.js — belt splits, and the bands between factories.
 *
 * Splits: splitters and mergers that turn some belts into exact others.
 *
 * Satisfactory splitters divide evenly into 2 or 3; mergers join up to 3.
 * One belt into exact shares p₁ : p₂ : … (summing to d) is a tree of splitters
 * into N equal streams, N = 2^a·3^b ≥ d, each output taking pᵢ of them; the
 * N − d spare streams loop back into the belt (so every stream carries
 * belt ÷ d). Outputs take whole sub-trees, biggest first, so few structures.
 *
 * Several belts in: each feeds some of the outputs (an output may take from
 * several), so most belts need one splitter or none. The ways of sharing the
 * belts out are searched (every order of the belts and outputs, filled in
 * turn), and merging them all into one first; the fewest splitters and
 * mergers wins — then no belt over its tier, then the fewest loop-backs.
 *
 * Pure functions — no DOM — so they can be checked on their own.
 */

const r6 = v => Math.round(v * 1e6) / 1e6;
const MAX_STREAMS = 6561;

// Shares as small whole numbers: rates → integers (to 0.001) ÷ their gcd
export function shares(rates) {
  const scale = 1000;
  const ints = rates.map(r => Math.round(r * scale));
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = ints.filter(x => x > 0).reduce(gcd, 0) || 1;
  return ints.map(x => x / g);
}

// Smallest N = 2^a·3^b ≥ d, splitting by 2 first (smaller trees)
export function streamCount(d) {
  let best = null;
  for (let b = 0, p3 = 1; p3 <= 2 * d + 2; b++, p3 *= 3) {
    let a = 0, n = p3;
    while (n < d) { n *= 2; a++; }
    if (!best || n < best.n || (n === best.n && b < best.b)) best = { n, a, b };
  }
  return best;
}

// ── Building a design: a graph of belts, splitters and mergers ──
const node = (g, kind, extra = {}) => { g.nodes.push({ id: g.nodes.length, kind, ...extra }); return g.nodes.length - 1; };
const edge = (g, a, b, rate, back = false) => g.edges.push({ a, b, rate: r6(rate), back });
// Join belts with 3-way mergers, down to `to` belts (null when counting: just how many)
function join(g, list, to = 1) {
  let n = 0;
  list = [...list];
  while (list.length > to) {
    const k = Math.min(3, list.length - to + 1);
    const take = list.splice(0, k), rate = take.reduce((s, p) => s + p.rate, 0);
    n++;
    if (g) { const m = node(g, 'merge'); take.forEach(p => edge(g, p.src, m, p.rate, p.back)); list.push({ src: m, rate, back: take.some(p => p.back) }); }
    else list.push({ rate });
  }
  return { n, list };
}

/** One belt of `rate` into exact `amounts` (summing to it). */
export function splitBelt(rate, amounts, g = null, src = null) {
  if (amounts.length === 1) return { splitters: 0, mergers: 0, pieces: [[{ src, rate }]], loop: 0, load: rate };
  const parts = shares(amounts);
  const d = parts.reduce((s, p) => s + p, 0);
  const { n: N, a, b } = streamCount(d);
  if (N > MAX_STREAMS) return null;
  const factors = [...Array(a).fill(2), ...Array(b).fill(3)];
  const per = rate / d, loop = N - d;
  const m0 = g && loop ? node(g, 'merge') : null;          // where the spare streams come back in
  if (m0 != null) edge(g, src, m0, rate);
  const free = [{ size: N, depth: 0, src: m0 ?? src }];
  let splitters = 0;
  const take = amount => {
    const got = [];
    let left = amount;
    while (left > 0) {
      free.sort((x, y) => y.size - x.size);
      const i = free.findIndex(f => f.size <= left);
      if (i >= 0) {
        const f = free.splice(i, 1)[0];
        got.push({ src: f.src, rate: f.size * per }); left -= f.size;
      } else {
        // split the smallest sub-tree still bigger than what's needed
        let j = -1;
        free.forEach((f, k) => { if (f.size > left && (j < 0 || f.size < free[j].size)) j = k; });
        const f = free.splice(j, 1)[0], ways = factors[f.depth];
        const s = g ? node(g, 'split') : null;
        if (g) edge(g, f.src, s, f.size * per);
        for (let c = 0; c < ways; c++) free.push({ size: f.size / ways, depth: f.depth + 1, src: s });
        splitters++;
      }
    }
    return got;
  };
  const pieces = new Array(parts.length);
  parts.map((p, i) => [p, i]).sort((x, y) => y[0] - x[0]).forEach(([p, i]) => { pieces[i] = take(p); });
  let mergers = 0;
  if (loop) {
    const back = take(loop).map(p => ({ ...p, back: true }));
    const j = join(g, back, 2);                             // the input merger takes the belt and two more
    mergers = 1 + j.n;
    if (g) j.list.forEach(p => edge(g, p.src, m0, p.rate, true));
  }
  return { splitters, mergers, pieces, loop: loop * per, load: rate + loop * per };
}

// Every distinct order of a list (equal values aren't told apart), at most `cap`
function* orders(vals, cap) {
  const keys = [...new Set(vals)], count = new Map(keys.map(k => [k, vals.filter(v => v === k).length]));
  const cur = [];
  let n = 0;
  function* rec() {
    if (n >= cap) return;
    if (cur.length === vals.length) { n++; yield [...cur]; return; }
    for (const k of keys) {
      if (!count.get(k)) continue;
      count.set(k, count.get(k) - 1); cur.push(k);
      yield* rec();
      cur.pop(); count.set(k, count.get(k) + 1);
    }
  }
  yield* rec();
}

// Share the belts out in turn: belt i fills outputs in order until it runs out
function fill(ins, outs, io, oo) {
  const inLeft = ins.map(r => r), outLeft = outs.map(o => o.rate), alloc = ins.map(() => []);
  let p = 0, q = 0;
  while (p < io.length && q < oo.length) {
    const i = io[p], j = oo[q], amt = r6(Math.min(inLeft[i], outLeft[j]));
    if (amt > 1e-9) alloc[i].push([j, amt]);
    inLeft[i] = r6(inLeft[i] - amt); outLeft[j] = r6(outLeft[j] - amt);
    if (inLeft[i] <= 1e-9) p++;
    if (outLeft[j] <= 1e-9) q++;
  }
  return alloc;
}

// How good a way of sharing is: [belts over the tier, structures, loop-backs, heaviest belt]
function score(belts, outs, alloc, cap, memo) {
  let splitters = 0, mergers = 0, loop = 0, over = 0, load = 0;
  const pieces = outs.map(() => 0);
  for (let i = 0; i < belts.length; i++) {
    const t = alloc[i];
    if (!t.length) continue;
    const key = belts[i] + '|' + t.map(x => x[1]).join(',');
    let r = memo.get(key);
    if (r === undefined) { r = splitBelt(belts[i], t.map(x => x[1])); memo.set(key, r && { ...r, pieces: r.pieces.map(p => p.length) }); r = memo.get(key); }
    if (!r) return null;
    splitters += r.splitters; mergers += r.mergers; loop += r.loop;
    load = Math.max(load, r.load);
    if (r.load > cap + 1e-6) over++;
    t.forEach(([j], k) => { pieces[j] += r.pieces[k]; });
  }
  outs.forEach((o, j) => { if (!o.rest) mergers += Math.max(0, Math.ceil((pieces[j] - 1) / 2)); });
  return { splitters, mergers, key: [over, splitters + mergers, loop, load] };
}
const better = (a, b) => { for (let k = 0; k < a.length; k++) if (Math.abs(a[k] - b[k]) > 1e-9) return a[k] < b[k]; return false; };

/** Belts `ins` (/min each) into exact `outs`. */
export function design(ins, outs, { cap = Infinity, limit = 4000 } = {}) {
  ins = ins.filter(r => r > 0).map(r6); outs = outs.filter(r => r > 0).map(r6);
  if (!ins.length || !outs.length) return null;
  const I = r6(ins.reduce((s, r) => s + r, 0)), O = r6(outs.reduce((s, r) => s + r, 0));
  if (O > I + 1e-6) return { error: `${+O.toFixed(3)}/min out, only ${+I.toFixed(3)}/min in` };
  const want = outs.map(rate => ({ rate }));
  const rest = I - O > 1e-6 ? r6(I - O) : 0;
  if (rest) want.push({ rate: rest, rest: true });
  const memo = new Map();
  let best = null, tried = 0;
  const consider = (belts, alloc, merged) => {
    const s = score(belts, want, alloc, cap, memo);
    tried++;
    if (!s) return;
    if (merged) { s.mergers += Math.ceil((ins.length - 1) / 2); s.key[1] = s.splitters + s.mergers; if (I > cap + 1e-6) s.key[0]++; }
    if (!best || better(s.key, best.key)) best = { ...s, belts, alloc, merged };
  };
  // the belts in every order, the outputs in every order (big lists: as many as `limit` allows)
  const idx = a => a.map((_, i) => i);
  const inOrders = [...orders(ins, 50)], outCap = Math.max(20, Math.floor(limit / inOrders.length));
  const wantRates = want.map(o => o.rate + (o.rest ? 1e-7 : 0));   // the rest is its own kind
  const asIdx = (vals, src) => { const used = new Set(); return vals.map(v => { const k = src.findIndex((x, n) => x === v && !used.has(n)); used.add(k); return k; }); };
  const outOrders = [[...idx(want)].sort((a, b) => want[b].rate - want[a].rate), [...idx(want)].sort((a, b) => want[a].rate - want[b].rate),
    ...[...orders(wantRates, outCap)].map(v => asIdx(v, wantRates))];
  inOrders.forEach(iv => { const io = asIdx(iv, ins); outOrders.forEach(oo => consider(ins, fill(ins, want, io, oo), false)); });
  if (ins.length > 1) consider([I], fill([I], want, [0], idx(want)), true);
  if (!best) return { error: 'These rates need too many streams for a practical balancer — round them.' };

  // Draw the winner
  const g = { nodes: [], edges: [] };
  const inNodes = ins.map(rate => node(g, 'in', { rate }));
  const outNodes = want.map(o => node(g, 'out', { rate: o.rate, rest: !!o.rest }));
  let srcs = inNodes.map((n, i) => ({ src: n, rate: ins[i] }));
  if (best.merged) {
    const j = join(g, srcs);
    srcs = j.list;
  }
  const got = want.map(() => []);
  best.alloc.forEach((t, i) => {
    if (!t.length) return;
    const r = splitBelt(best.belts[i], t.map(x => x[1]), g, srcs[i].src);
    t.forEach(([j], k) => got[j].push(...r.pieces[k]));
  });
  let over = 0;
  want.forEach((o, j) => {
    if (o.rest) { got[j].forEach(p => edge(g, p.src, outNodes[j], p.rate)); return; }
    const one = join(g, got[j]).list[0];
    edge(g, one.src, outNodes[j], one.rate);
  });
  g.edges.forEach(e => { e.over = e.rate > cap + 1e-6; if (e.over) over++; });
  return { graph: g, splitters: best.splitters, mergers: best.mergers, rest, over, tried, merged: best.merged,
           loop: r6(best.alloc.reduce((s, t, i) => s + (t.length > 1 ? splitBelt(best.belts[i], t.map(x => x[1])).loop : 0), 0)) };
}

/** "4 x 120 into 5 x 80 + 40 + 20 + 20": belts in, belts out. */
export function parseSplit(text, ev) {
  const m = String(text).split(/\s+(?:into|to)\s+|\s*(?:->|→|=>|>)\s*/i);
  if (m.length !== 2 || !m[0].trim() || !m[1].trim()) return null;
  const side = s => {
    const out = [];
    for (const term of s.split(/[+,](?![^(]*\))/)) {
      const t = term.trim();
      if (!t) return null;
      const c = t.match(/^(\d+)\s*[x×]\s*(.+)$/i);
      const n = c ? +c[1] : 1, v = ev(c ? c[2] : t);
      if (!(v > 0) || !(n >= 1) || n > 64) return null;
      for (let k = 0; k < n; k++) out.push(v);
    }
    return out.length ? out : null;
  };
  const ins = side(m[0]), outs = side(m[1]);
  return ins && outs ? { ins, outs } : null;
}

// ── Drawing: columns from the belts in to the belts out ──
/** The design as SVG markup (fmt: a number as text; color: the belts', its item's). */
export function splitSVG(g, fmt, color = null) {
  const CW = 96, RH = 40, PW = 58, PH = 22, S = 20;
  const depth = g.nodes.map(() => 0), into = g.nodes.map(() => []);
  g.edges.forEach(e => { if (!e.back) into[e.b].push(e.a); });
  const seen = new Map();
  const dep = n => {
    if (seen.has(n)) return seen.get(n);
    seen.set(n, 0);
    const d = into[n].length ? 1 + Math.max(...into[n].map(dep)) : 0;
    seen.set(n, d); return d;
  };
  g.nodes.forEach(n => { depth[n.id] = dep(n.id); });
  const last = Math.max(...g.nodes.map(n => depth[n.id]), 1);
  g.nodes.forEach(n => { if (n.kind === 'out') depth[n.id] = last; if (n.kind === 'in') depth[n.id] = 0; });
  // rows: each column ordered by where what feeds it sits
  const cols = [];
  g.nodes.forEach(n => (cols[depth[n.id]] = cols[depth[n.id]] || []).push(n.id));
  const row = new Map();
  cols.forEach(c => c.forEach((id, k) => row.set(id, k)));
  for (let pass = 0; pass < 3; pass++) {
    cols.forEach((c, d) => {
      if (!d || !c) return;
      const at = id => (into[id].length ? into[id].reduce((s, a) => s + row.get(a), 0) / into[id].length : row.get(id));
      c.sort((x, y) => at(x) - at(y) || x - y);
      // spread out so nothing overlaps, as near its feeders as it can be
      let next = 0;
      c.forEach(id => { const r = Math.max(next, Math.round(at(id) * 2) / 2); row.set(id, r); next = r + 1; });
    });
  }
  const H = Math.max(...[...row.values()]) + 1;
  const xy = id => [PW / 2 + 1 + depth[id] * CW, 20 + row.get(id) * RH];
  const W = 40 + last * CW + PW, Hpx = 30 + H * RH + (g.edges.some(e => e.back) ? 24 : 0);
  const half = n => (n.kind === 'in' || n.kind === 'out' ? PW / 2 : S / 2);
  let s = '';
  g.edges.forEach(e => {
    const A = g.nodes[e.a], B = g.nodes[e.b];
    const [ax, y1] = xy(e.a), [bx, y2] = xy(e.b), x1 = ax + half(A), x2 = bx - half(B);
    const cls = `sp-e${e.over ? ' over' : ''}${e.back ? ' back' : ''}`;
    let d, lx, ly;
    if (e.back) {
      const yb = Hpx - 12;
      d = `M${x1},${y1} C${x1 + 40},${yb} ${x2 - 40},${yb} ${x2},${y2}`;
      lx = (x1 + x2) / 2; ly = yb - 4;
    } else {
      const mx = (x1 + x2) / 2;
      d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
      lx = mx; ly = (y1 + y2) / 2 - 4;
    }
    // a rate the box at either end already shows isn't written again
    const said = (A.kind === 'in' || B.kind === 'out') && Math.abs((A.kind === 'in' ? A.rate : B.rate) - e.rate) < 1e-6;
    s += `<path class="${cls}" d="${d}"${color && !e.over && !e.back ? ` style="stroke:${color}"` : ''}/>${said && !e.over ? '' : `<text class="sp-r${e.over ? ' over' : ''}" x="${lx}" y="${ly}" text-anchor="middle">${fmt(e.rate)}</text>`}`;
  });
  g.nodes.forEach(n => {
    const [x, y] = xy(n.id);
    if (n.kind === 'in' || n.kind === 'out') {
      s += `<rect class="sp-b ${n.kind}${n.rest ? ' rest' : ''}" x="${x - PW / 2}" y="${y - PH / 2}" width="${PW}" height="${PH}" rx="11"/>
        <text class="sp-bt" x="${x}" y="${y + 4}" text-anchor="middle">${n.rest ? '↯ ' : ''}${fmt(n.rate)}</text>`;
    } else {
      s += `<rect class="sp-n ${n.kind}" x="${x - S / 2}" y="${y - S / 2}" width="${S}" height="${S}" rx="4"/>
        <text class="sp-nt" x="${x}" y="${y + 4}" text-anchor="middle">${n.kind === 'split' ? 'S' : 'M'}</text>`;
    }
  });
  return `<svg class="sp-svg" width="${W}" height="${Hpx}" viewBox="0 0 ${W} ${Hpx}">${s}</svg>`;
}

/** One belt of `rate` evenly into `n` machines, as a pattern you can repeat:
 *  split 2 or 3 ways, then each of those again, until there's a belt per
 *  machine.
 */
export function feedPattern(rate, n) {
  const { n: ends, a, b } = streamCount(n);
  const splits = [...Array(a).fill(2), ...Array(b).fill(3)];
  let belts = 1, splitters = 0;
  splits.forEach(f => { splitters += belts; belts *= f; });
  const spare = ends - n, each = rate / n;
  return { splits, ends, spare, each, load: each * ends, splitters };
}


// ══════════════════════════════════════════════════════════
// BANDS BETWEEN FACTORIES
// ══════════════════════════════════════════════════════════…
/** Bands: everything moving between two factories as one band. */
// A colour per item, the same wherever it moves: one of twelve that read apart
// on the dark board (fluids from their own blues)
const PALETTE = ['#e6a23c', '#4fb3a9', '#d9616f', '#8f7cf0', '#7bc96f', '#e07f3a',
                 '#5aa0e8', '#c977c9', '#c9b458', '#6dc3d6', '#e58fb0', '#9aa6b8'];
const FLUIDS = ['#3fa7f5', '#5bc8f0', '#2f7fd8', '#7fb7d9'];
const hash = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
export const itemColor = (item, fluid = false) =>
  (fluid ? FLUIDS : PALETTE)[hash(item) % (fluid ? FLUIDS.length : PALETTE.length)];

/** The stripes of a straight band from point p to point q: each item a line
 *  of its own width, side by side across the band, centred on p–q.
 */
export function bandStripes(p, q, items, scale, minPx = 2) {
  const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;                 // across the band
  const ws = items.map(f => Math.max(minPx, f.rate * scale));
  const width = ws.reduce((s, w) => s + w, 0);
  let off = -width / 2;
  const stripes = items.map((f, i) => {
    const c = off + ws[i] / 2;
    off += ws[i];
    return { flow: f, w: ws[i], x1: p[0] + nx * c, y1: p[1] + ny * c, x2: q[0] + nx * c, y2: q[1] + ny * c };
  });
  return { width, stripes };
}

/** px per item/min so the fullest band is at most maxPx wide. */
export const bandScale = (bundles, maxPx = 30) =>
  Math.min(1, maxPx / Math.max(1e-9, ...bundles.map(g => g.total)));

// ── Manifolds, simulated ──────────────────────────────────────────────────────
// A manifold is a row of splitters, a machine off each, the belt running on to
// the next; the last machine takes the belt's end.
export const manifoldTree = needs => (needs.length === 1 ? { m: needs[0] } : { s: [{ m: needs[0] }, manifoldTree(needs.slice(1))] });

/** Splitters of 2 and 3 that cut a belt into k equal parts (k = 2^a·3^b): the
 *  ways, in turn ([2, 3] for 6), or null when it can't be done evenly. */
export function evenSplit(k) {
  const f = [];
  let n = k;
  while (n % 3 === 0 && n > 1) { f.push(3); n /= 3; }
  while (n % 2 === 0) { f.push(2); n /= 2; }
  return n === 1 ? f.sort((a, b) => a - b) : null;
}

/** An exact k-way split from splitters of 2 and 3: split to m = the smallest
 *   2^a·3^b ≥ k, and when m > k merge the m − k spare outputs back into the
 *   input (a loop-back balancer), so each of the k gets exactly 1/k.
 */
export function balancer(k) {
  let m = Math.max(1, Math.round(k) || 1);
  while (!evenSplit(m)) m++;
  const ways = evenSplit(m);
  const splitters = ways.reduce((a, _, i) => a + ways.slice(0, i).reduce((p, x) => p * x, 1), 0);
  return { k, m, ways, splitters, loop: m - k, mergers: m > k ? 1 : 0 };
}

/** The machines (their needs, in order down the belt) in groups of `sizes`, an
 *   exact early split (a balancer) feeding each group its own manifold: the tree
 *   (one equal-share node over the groups — a balancer's outputs share evenly…
 */
/** What feeds a block's machines (fastest first), pipe or belt alike: the faster ones ahead of any
 *  split — they fill first, and the rest goes on into it — then the rest split into `sizes`' groups
 *  (each its own manifold; a balancer shares between groups of equal machines exactly). */
export function feedTree(needs, sizes = [needs.length]) {
  const base = Math.min(...needs);
  let p = 0;
  if (sizes.length > 1) while (p < needs.length - 1 && needs[p] > base + 1e-9) p++;
  const left = sizes.slice();
  for (let k = p; k > 0;) { const d = Math.min(k, left[0]); left[0] -= d; k -= d; if (!left[0]) left.shift(); }
  const rest = needs.slice(p), tail = left.length > 1 ? groupTree(rest, left).node : manifoldTree(rest);
  return needs.slice(0, p).reduceRight((acc, m) => ({ s: [{ m }, acc] }), tail);
}
export function groupTree(needs, sizes) {
  const groups = [];
  let at = 0;
  sizes.forEach(n => { groups.push(manifoldTree(needs.slice(at, at + n))); at += n; });
  const bal = balancer(groups.length);
  // the splitters as built: each parts what reaches it evenly 2 or 3 ways, among the outputs that can take
  // (one that can't, its part to the others of that splitter). A loop-back balancer sends its spares round
  // again: its outputs share as one
  const nest = (list, d) => (list.length === 1 ? list[0] : d >= bal.ways.length ? { s: list }
    : { s: Array.from({ length: bal.ways[d] }, (_, i) => nest(list.slice(i * list.length / bal.ways[d], (i + 1) * list.length / bal.ways[d]), d + 1)) });
  return { node: groups.length === 1 ? groups[0] : bal.loop ? { s: groups } : nest(groups, 0), splitters: bal.splitters, bal };
}

/** Simulate a tree fed `rate`/min from empty — exactly, from event to event (see simulateFactory).
 *  → {t: s until every machine runs at 100% for good (Infinity: never — the
 *  belt brings less than they take), first: s until the first does, short: /min the belt is short}. */
export function simulateFill(tree, rate, { hold = 100, max = 3600 } = {}) {
  const leaves = [];
  const walk = n => { if (n.m != null) leaves.push(n); else n.s.forEach(walk); };
  walk(tree);
  const r = solveFactory([{ n: leaves.length, w: leaves.map(() => 1), ins: [{ item: 'x', tree, hold, per: 0 }], outs: {} }],
    [{ to: 0, item: 'x', from: -1, rate }], { max });
  const needAll = leaves.reduce((a, l) => a + l.m, 0);
  return { t: isFinite(r.t) ? Math.round(r.t * 10) / 10 : Infinity, first: r.first, short: isFinite(r.t) ? 0 : Math.max(0, needAll - rate) };
}

/** Sizes of k groups of n machines, as equal as can be (bigger first). */
export const groupSizes = (n, k) => { const g = Math.max(1, Math.min(k || 1, n)); return Array.from({ length: g }, (_, i) => Math.floor(n / g) + (i < n % g ? 1 : 0)); };

/** The fewest groups of a block's n machines that bring every input's manifold
 *   to 100% within `limit` s.
 */
export function planGroups(n, inputs, limit, min = 1, opts = {}) {
  const timeOf = (k, max = opts.max) => {      // a trial stops just past the limit: over it is all it needs to know
    const sizes = groupSizes(n, k);
    let worst = 0;
    for (const x of inputs) {
      const needs = x.needs || Array(n).fill(x.per);                // each machine's, at its clock
      worst = Math.max(worst, simulateFill(feedTree(needs, sizes), needs.reduce((a, v) => a + v, 0), { ...opts, max, hold: x.hold }).t);
      if (worst === Infinity) break;
    }
    return worst;
  };
  const trial = k => timeOf(k, limit + 1);          // a trial goes just past the limit: over it is all it needs to know
  const k0 = Math.max(1, Math.min(n, min)), now = limit === null || !(limit >= 0) ? timeOf(k0) : trial(k0);   // over the limit: Infinity will do
  const pick = (k, t) => ({ k, sizes: groupSizes(n, k), t, now, bal: balancer(k) });
  if (!(limit >= 0) || limit === null || now <= limit) return pick(k0, now);
  // candidates: each biggest-group size (it decides), and every count that
  // splits exactly (2s and 3s: no loop back), fewest first
  const ks = new Set();
  for (let g = Math.ceil(n / k0) - 1; g >= 1; g--) ks.add(Math.max(k0, Math.ceil(n / g)));
  for (let k = k0 + 1; k <= n; k++) if (evenSplit(k)) ks.add(k);
  const order = [...ks].filter(k => k > k0).sort((a, b) => a - b);
  // the first that makes it; with opts.score (k, balancer) → cost, also the
  // next few that make it, and the cheapest of them (say, one that needs no
  // faster belt for its loop)…
  let best = null, after = 0;
  for (const k of order) {
    if (best && (!opts.score || ++after > 4)) break;
    const t = trial(k);
    if (t > limit) continue;
    const c = opts.score ? opts.score(k, balancer(k)) : 0;
    if (!best || c < best.c - 1e-9) best = { k, t, c };
  }
  return best ? pick(best.k, best.t) : pick(n, trial(n));
}

/** A whole factory starting from empty, stage by stage: every block's
 *  machines take their inputs as the blocks upstream make them, so a block
 *  starts only once what feeds it arrives — `delay` s down the belt. A machine
 *  runs as far as its scarcest input lets it and takes up to a stack of each
 *  into its slots; what it makes goes down the belts as far as they carry
 *  (`cap` /min). What the block downstream can't take waits on the belt; a
 *  belt backed up end to end takes no more than is taken off it, the rest
 *  goes into the output slots (a stack each, `outHold`), and a machine whose
 *  output slot is full stops.
 *  blocks: [{n, ins: [{item, per, hold, sizes, fluid}], outs: {item: per a
 *  machine /min}, outHold: {item: a slot}, w: [each machine's clock against
 *  the average — 1 each if left out]}]; feeds: [{to (a block's index, or -1:
 *  away — a sink, storage, OUT), item, from (a block's index, or -1: from
 *  outside at `rate` /min from the start), share (of what `from` makes of it),
 *  rate (/min, when it all runs), delay, cap, priority (into a priority merger's first input), rank (out of
 *  its maker: lower first, the rest its overflow; equal ranks share by weight — evenly, or a ratio balancer's
 *  outputs each)}]; an input
 *  with `full` starts with a stack in each machine.
 *  → {t: s until every machine runs at 100% for good, done: [s per block]} */
export function simulateFactory(blocks, feeds, { max = 4 * 3600 } = {}) {
  const r = solveFactory(blocks, feeds, { max });
  return { t: r.t, done: r.done };
}

// Solved exactly, event to event. Between two events every rate is constant — what each splitter
// shares out, what each machine takes and makes, what each belt carries — so every slot, belt and
// output slot fills or empties along a straight line, and the next event is when the first of them
// is full or empty, or a change in what a block sends arrives down its belt. At each event the
// rates are worked out again: blocks downstream first (a belt backed up to its start limits its
// sender); a splitter shares evenly among the outputs that can still take (a machine whose slot
// isn't full takes all it's offered; a full one, what it uses). Done: the last moment any machine
// runs short; never, if it settles with one still short.
const FAST = 1e6;                    // a belt with no limit given: as good as instant
const FULL = 0.999;                  // at 100%: to the planner's 0.1% (a loop of what a block makes itself creeps up to it)
const NEAR = 0.05;                   // nothing is instant: a belt or pipe between blocks is 1 m at least
function solveFactory(blocks, feeds, { max = 4 * 3600, events = 200000 } = {}) {
  const B = blocks.map(b => {
    const w = b.w || Array(b.n).fill(1);
    const ins = b.ins.map(x => {
      let tree = x.tree;
      if (!tree) {
        // a manifold — a pipe's as a belt's — fills from the front (the fastest machines first), through its split
        const needs = w.map(v => x.per * v), sizes = x.sizes || [b.n];
        tree = feedTree(needs, sizes);
      }
      const leaves = [];
      const walk = nd => { if (nd.m != null) { nd._b = 0; nd._in = 0; leaves.push(nd); } else nd.s.forEach(walk); };
      walk(tree);
      // full: primed, a stack each; prime: loaded by hand with that much each (crafts' worth) before it starts
      leaves.forEach((l, i) => { l._i = i; l._hold = x.hold; if (x.full) l._b = x.hold; else if (x.prime > 0) l._b = Math.min(x.hold, x.prime); l._req = x.req || 0; l._on = !(l._req > 0) || l._b >= l._req - 1e-9; });
      return { ...x, tree, leaves, db: new Float64Array(leaves.length) };
    });
    const outs = Object.entries(b.outs || {});
    // wo: what each machine makes against the block's average — its clock, and its somersloops' boost
    return { ...b, w, wo: b.wo || w, ins, outs, ob: Object.fromEntries(outs.map(([it]) => [it, 0])), dob: {}, run: new Float64Array(b.n), last: 0, short: false };
  });
  // the belts, in items a second: what each has sent and when (it arrives `delay` later); what waits
  // at its far end (q), at most a belt's worth (qcap: as many as it carries in its run)
  const F = feeds.map((f, i) => {
    const cap = f.cap != null && isFinite(f.cap) ? f.cap / 60 : FAST, delay = f.from >= 0 && f.to >= 0 ? Math.max(f.delay || 0, NEAR) : f.delay || 0;
    // lag: the sender's batch time — what it makes comes out that long after it starts (not on the belt)
    return { ...f, i, delay, lag: f.lag || 0, cap, q: 0, dq: 0, qcap: cap * delay, took: 0, send: 0,
             hist: [[0, f.from < 0 ? (f.rate || 0) / 60 : 0]], p: 0, at: 0 };
  });
  B.forEach((b, bi) => {
    b.ins.forEach(x => { x.fs = F.filter(f => f.to === bi && f.item === x.item); });
    b.outF = b.outs.map(([it, per]) => [it, per, F.filter(f => f.from === bi && f.item === it)]);
  });
  // downstream first: a block before the blocks that feed it (a loop: as listed)
  const order = [], seen = new Set();
  const visit = bi => { if (seen.has(bi)) return; seen.add(bi); F.filter(f => f.from === bi && f.to >= 0).forEach(f => visit(f.to)); order.push(bi); };
  B.forEach((_, bi) => visit(bi));
  // what reaches the far end now: time only goes forward, so each belt keeps its place in what it sent
  const arrival = (f, t) => {
    const d = f.delay + f.lag;
    while (f.p + 1 < f.hist.length && f.hist[f.p + 1][0] + d <= t + 1e-9) f.p++;
    return f.hist[f.p][0] + d <= t + 1e-9 ? f.hist[f.p][1] : 0;
  };
  // what a part of a tree can take: a machine whose slot isn't full, all it's offered; a full one, what it uses
  const cap = (n, run) => {
    if (n.m != null) return (n._cap = n._b >= n._hold - 1e-9 ? run[n._i] * n.m / 60 : Infinity);
    let c = 0;
    for (const k of n.s) c += cap(k, run);
    return (n._cap = c);
  };
  const give = (n, f) => {
    if (n.m != null) { const t = Math.min(f, n._cap); n._in = t; return t; }
    if (f >= n._cap - 1e-12) { let t = 0; for (const k of n.s) t += give(k, k._cap); return t; }
    let left = f, open = n.s, taken = 0;
    for (;;) {
      const per = left / open.length, small = open.filter(k => k._cap < per - 1e-12);
      if (!small.length) break;
      for (const k of small) { const t = give(k, k._cap); taken += t; left -= t; }
      open = open.filter(k => k._cap >= per - 1e-12);
      if (!open.length) return taken;
    }
    for (const k of open) taken += give(k, left / open.length);
    return taken;
  };
  // what reaches a block's input from a belt: what arrives — or, while items wait at its end, the belt at full speed
  const offer = f => (f.q > 1e-9 ? f.cap : f.at);
  // a belt backed up end to end
  const jammed = f => f.to >= 0 && f.qcap > 0 && f.q >= f.qcap - 1e-9;
  const snap = (v, hi) => (v < 1e-7 ? 0 : Math.abs(v - hi) < 1e-7 ? hi : Math.max(0, Math.min(hi, v)));
  const capOf = (b, it) => (b.outHold?.[it] ?? 100) * b.n;
  // only what something happened to is worked out again; everything else keeps its rates, and is
  // brought up to the moment only when it's looked at
  B.forEach(b => { b.t0 = 0; b.next = Infinity; b.dirty = true; });
  F.forEach(f => { f.t0 = 0; f.nextQ = Infinity; });
  const bring = (b, t) => {
    const h = t - b.t0;
    if (h > 0) {
      for (const x of b.ins) x.leaves.forEach((l, i) => { if (x.db[i]) l._b = snap(l._b + x.db[i] * h, x.hold); });
      for (const [it] of b.outs) if (b.dob[it]) b.ob[it] = snap(b.ob[it] + b.dob[it] * h, capOf(b, it));
      if (b.short) b.last = t;
    }
    b.t0 = t;
  };
  const bringF = (f, t) => { const h = t - f.t0; if (h > 0 && f.dq) f.q = snap(f.q + f.dq * h, f.qcap); f.t0 = t; };
  const queueNext = (f, t) => {
    f.nextQ = f.dq > 1e-12 && f.q < f.qcap - 1e-9 ? t + (f.qcap - f.q) / f.dq : f.dq < -1e-12 && f.q > 1e-9 ? t + f.q / -f.dq : Infinity;
  };
  const evalBlock = (b, bi, t) => {
    bring(b, t);
    b.dirty = false;
    for (const x of b.ins) for (const f of x.fs) { bringF(f, t); f.at = arrival(f, t); }
    for (const [, , fs] of b.outF) for (const f of fs) bringF(f, t);
    const run = b.run;
    // what it makes may go only as fast as its belts take it: a belt backed up to its start, what's taken off it
    const room = b.outF.map(([it, per, fs]) => [it, per, fs.reduce((a, f) => a + (jammed(f) ? Math.min(f.cap, f.took) : f.cap), 0)]);
    let rOut = 1;
    for (let pass = 0; pass < 4; pass++) {
      run.fill(Math.min(1, rOut));
      // a machine starts once it holds what one craft takes of every input (req): till then it only takes
      for (const x of b.ins) for (const l of x.leaves) if (!l._on) { if (l._b >= l._req - 1e-9) l._on = true; else run[l._i] = 0; }
      // a machine runs as far as its scarcest input lets it: a slot with items in it, fully; an empty one,
      // as far as what reaches it (with several inputs, again while one slowing a machine changes another's share)
      for (let k = 0, moved = true; moved && k < (b.ins.length > 1 ? 4 : 1); k++) {
        moved = false;
        for (const x of b.ins) {
          cap(x.tree, run);
          for (const l of x.leaves) l._in = 0;
          give(x.tree, x.fs.reduce((a, f) => a + offer(f), 0));
          for (const l of x.leaves) if (l._b <= 1e-9 && l.m > 0) { const r = l._in / (l.m / 60); if (r < run[l._i] - 1e-12) { run[l._i] = r; moved = true; } }
        }
      }
      // its output slots full, and more made than can leave: it slows to what can
      let next = 1;
      for (const [it, per, sendable] of room) {
        const made = b.wo.reduce((a, v, i) => a + run[i] * v, 0) * per / 60;
        if (b.ob[it] >= capOf(b, it) - 1e-9 && made > sendable + 1e-12) next = Math.min(next, rOut * sendable / made);
      }
      if (next >= rOut - 1e-12) break;
      rOut = next;
    }
    // its inputs: what each machine's slot gains or loses; what each belt hands over, and what waits on it
    for (const x of b.ins) {
      const off = x.fs.map(offer), got = off.reduce((a, v) => a + v, 0);
      cap(x.tree, run);
      for (const l of x.leaves) l._in = 0;
      const took = give(x.tree, got);
      x.leaves.forEach((l, i) => { x.db[i] = l._in - run[i] * l.m / 60; if (l._b <= 1e-9 && x.db[i] < 0) x.db[i] = 0; });
      // a merger takes from its belts in turn: an even share each, none more than it has; a priority merger
      // all its priority belt brings first (a dedicated line, never held back by an overflow merged in)
      const tk = off.map(() => 0);
      let left = took;
      x.fs.forEach((f, j) => { if (f.priority) { tk[j] = Math.min(off[j], left); left -= tk[j]; } });
      for (let open = off.map((_, j) => j).filter(j => !x.fs[j].priority); left > 1e-12 && open.length;) {
        const per = left / open.length, small = open.filter(j => off[j] - tk[j] <= per + 1e-12);
        if (!small.length) { open.forEach(j => { tk[j] += per; }); break; }
        small.forEach(j => { left -= off[j] - tk[j]; tk[j] = off[j]; });
        open = open.filter(j => !small.includes(j));
      }
      x.fs.forEach((f, j) => {
        const was = f.took;
        f.took = tk[j];
        if (f.from >= 0 && Math.abs(f.took - was) > 1e-9) B[f.from].dirty = true;   // what its sender may send changes
        // a belt backed up end to end moves as one: what's put on at its start comes off its end at once
        f.used = jammed(f) ? f.send : f.at;
        f.dq = f.used - f.took;
        if (f.q <= 1e-9 && f.dq < 0) f.dq = 0;
        if (f.q >= f.qcap - 1e-9 && f.dq > 0) f.dq = 0;
        queueNext(f, t);
      });
      if (first == null && x.leaves.some(l => l._b > 1e-9 || l._in >= l.m / 60 - 1e-12)) first = t;
    }
    b.short = false;
    for (let i = 0; i < b.n; i++) if (run[i] < FULL) b.short = true;
    if (b.short) b.last = t;
    // what it sends: what it makes, shared out by plan among its belts — one that's full or backed up
    // passes its part to the others (a splitter sends where it can); while its output slot has items in
    // it, as much as the belts take; what they can't, into the slot
    for (const [it, per, fs] of b.outF) {
      const made = b.wo.reduce((a, v, i) => a + run[i] * v, 0) * per / 60;
      const lim = fs.map(f => (jammed(f) ? Math.min(f.cap, f.took) : f.cap)), room2 = lim.reduce((a, v) => a + v, 0);
      const out = b.ob[it] > 1e-9 ? room2 : Math.min(made, room2);
      // splitters part it evenly among the belts that can take (a load balancer); belts ranked one after
      // another take in turn what the ones before can't (a Smart Splitter's overflow); what leaves the
      // factory takes only what's left
      const send = fs.map(() => 0), rk = f => (f.to < 0 ? Infinity : f.rank || 0);
      let left = out;
      for (const r of [...new Set(fs.map(rk))].sort((x, y) => x - y)) {
        const open0 = fs.map((_, j) => j).filter(j => rk(fs[j]) === r);
        // (a ratio balancer: each its number of the balancer's outputs)
        let open = open0;
        while (left > 1e-12 && open.length) {
          const W = open.reduce((a, j) => a + (fs[j].weight || 1), 0), full = open.filter(j => send[j] + left * (fs[j].weight || 1) / W >= lim[j] - 1e-12);
          if (!full.length) { for (const j of open) send[j] += left * (fs[j].weight || 1) / W; left = 0; break; }
          for (const j of full) { left -= lim[j] - send[j]; send[j] = lim[j]; }
          open = open.filter(j => !full.includes(j));
        }
      }
      fs.forEach((f, j) => {
        const was = f.send;
        f.send = send[j];
        // what goes out of the factory is gone: only a belt to a block keeps what it sent, to arrive later
        if (f.to >= 0 && Math.abs(send[j] - f.hist[f.hist.length - 1][1]) > 1e-9) f.hist.push([t, send[j]]);
        // backed up end to end, what it sends reaches the far end at once
        if (f.to >= 0 && Math.abs(f.send - was) > 1e-9 && jammed(f)) B[f.to].dirty = true;
      });
      b.dob[it] = made - (out - Math.max(0, left));
      if (b.ob[it] <= 1e-9 && b.dob[it] < 0) b.dob[it] = 0;
    }
    // its next event: a slot full or empty, its output slot full or empty
    let nx = Infinity;
    for (const x of b.ins) x.leaves.forEach((l, i) => {
      const d = x.db[i];
      if (d > 1e-12 && !l._on && l._b < l._req) nx = Math.min(nx, (l._req - l._b) / d);     // enough for its first craft
      if (d > 1e-12 && l._b < x.hold - 1e-9) nx = Math.min(nx, (x.hold - l._b) / d);
      else if (d < -1e-12 && l._b > 1e-9) nx = Math.min(nx, l._b / -d);
    });
    for (const [it] of b.outs) {
      const d = b.dob[it], c = capOf(b, it);
      if (d > 1e-12 && b.ob[it] < c - 1e-9) nx = Math.min(nx, (c - b.ob[it]) / d);
      else if (d < -1e-12 && b.ob[it] > 1e-9) nx = Math.min(nx, b.ob[it] / -d);
    }
    b.next = t + nx;
  };
  let t = 0, first = null, n = 0;
  const settle = () => {
    B.forEach(b => bring(b, t));
    const done = B.map(b => (b.short ? Infinity : b.last));
    return { t: B.some(b => b.short) ? Infinity : Math.max(0, ...B.map(b => b.last)), done, first: first ?? 0 };
  };
  for (;;) {
    // ── the rates now, of what something happened to (downstream first; again while a change reaches another at once) ──
    for (const f of F) { const a = arrival(f, t); if (f.to >= 0 && Math.abs(a - f.at) > 1e-12) B[f.to].dirty = true; f.at = a; }
    for (let again = 0; again < 4 * (B.length + 2) && B.some(b => b.dirty); again++)
      for (const bi of order) if (B[bi].dirty) evalBlock(B[bi], bi, t);
    // ── the next event ──
    let T = Infinity;
    for (const b of B) if (b.next < T) T = b.next;
    for (const f of F) {
      if (f.nextQ < T) T = f.nextQ;
      for (let k = f.p; k < f.hist.length; k++) if (f.hist[k][0] + f.delay + f.lag > t + 1e-9) { T = Math.min(T, f.hist[k][0] + f.delay + f.lag); break; }
    }
    if (!isFinite(T)) return settle();                // nothing changes from here on
    T = Math.max(T, t + 1e-9);
    if (T > max || ++n > events) { t = Math.min(T, max); return settle(); }
    t = T;
    // what it happened to
    for (const b of B) if (b.next <= t + 1e-9) b.dirty = true;
    for (const f of F) if (f.nextQ <= t + 1e-9) { if (f.from >= 0) B[f.from].dirty = true; if (f.to >= 0) B[f.to].dirty = true; }
  }
}
