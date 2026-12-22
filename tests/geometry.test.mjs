// Geometry (frontend/geometry.js): belt splits — every output gets exactly its
// rate, with few structures — and the bands between factories — one per pair,
// its items as stripes side by side, as wide as their rates.
//   node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { design, parseSplit, splitBelt, splitSVG, streamCount, feedPattern,
         bandStripes, bandScale, manifoldTree, groupTree, evenSplit, simulateFill, planGroups, balancer, simulateFactory, groupSizes, feedTree } from '../frontend/geometry.js';

// ── Belt splits ──
const ev = t => { const v = Number(t); return Number.isFinite(v) ? v : null; };

// Every output gets exactly its rate: follow the graph from the belts in
function check(d, ins, outs) {
  const g = d.graph, into = g.nodes.map(() => 0), from = g.nodes.map(() => 0);
  g.edges.forEach(e => { into[e.b] += e.rate; from[e.a] += e.rate; });
  g.nodes.forEach(n => {
    if (n.kind === 'in') assert.ok(Math.abs(from[n.id] - n.rate) < 1e-6, 'a belt in sends all it has');
    if (n.kind === 'out') assert.ok(Math.abs(into[n.id] - n.rate) < 1e-6, `output ${n.rate} gets ${into[n.id]}`);
    if (n.kind === 'split' || n.kind === 'merge') assert.ok(Math.abs(into[n.id] - from[n.id]) < 1e-6, 'nothing lost');
    if (n.kind === 'split') {
      const outs = g.edges.filter(e => e.a === n.id);
      assert.ok(outs.length === 2 || outs.length === 3);
      outs.forEach(e => assert.ok(Math.abs(e.rate - into[n.id] / outs.length) < 1e-6, 'a splitter divides evenly'));
    }
    if (n.kind === 'merge') assert.ok(g.edges.filter(e => e.b === n.id).length <= 3);
  });
  assert.equal(g.nodes.filter(n => n.kind === 'split').length, d.splitters);
  assert.equal(g.nodes.filter(n => n.kind === 'merge').length, d.mergers);
  const want = [...outs].sort((a, b) => a - b), got = g.nodes.filter(n => n.kind === 'out' && !n.rest).map(n => n.rate).sort((a, b) => a - b);
  assert.deepEqual(got, want);
  assert.equal(g.nodes.filter(n => n.kind === 'in').length, ins.length);
}

test('streams are 2^a·3^b and cover the shares', () => {
  for (const d of [1, 5, 7, 8, 13, 80]) {
    const { n } = streamCount(d);
    assert.ok(n >= d);
    let m = n; while (m % 2 === 0) m /= 2; while (m % 3 === 0) m /= 3;
    assert.equal(m, 1);
  }
});

test('one belt into exact shares', () => {
  assert.equal(splitBelt(780, [260, 260, 260]).splitters, 1);   // thirds: one splitter, nothing back
  assert.equal(splitBelt(780, [260, 260, 260]).loop, 0);
  for (const [i, o] of [[400, [395, 5]], [480, [300, 180]], [270, [45, 90, 135]], [60, [13.5, 46.5]], [120, [13.5, 46.5, 60]]]) {
    const d = design([i], o);
    check(d, [i], o);
  }
});

test('several belts: each feeds a few outputs, no big balancer', () => {
  const ins = [120, 120, 120, 120], outs = [80, 80, 80, 80, 80, 40, 20, 20];
  const d = design(ins, outs);
  check(d, ins, outs);
  assert.equal(d.merged, false);
  assert.ok(d.splitters + d.mergers <= 10, `${d.splitters} + ${d.mergers}`);
  const same = design([270, 270, 270], [405, 405]);
  check(same, [270, 270, 270], [405, 405]);
  assert.equal(same.splitters, 1);                // the middle belt halves
  const direct = design([120, 60], [60, 120]);    // belts that match go straight through
  assert.equal(direct.splitters + direct.mergers, 0);
});

test('left over leaves on its own; more out than in is an error', () => {
  const d = design([400], [100]);
  check(d, [400], [100]);
  assert.equal(d.rest, 300);
  assert.ok(design([100], [60, 50]).error);
});

test('belts over the tier show', () => {
  const d = design([780, 780], [1200, 360], { cap: 780 });
  assert.ok(d.over > 0);
  assert.ok(d.graph.edges.some(e => e.over));
});

test('parsing: belts, counts, sums', () => {
  assert.deepEqual(parseSplit('4 x 120 into 5 x 80 + 40 + 20 + 20', ev), { ins: [120, 120, 120, 120], outs: [80, 80, 80, 80, 80, 40, 20, 20] });
  assert.deepEqual(parseSplit('480 -> 300, 180', ev), { ins: [480], outs: [300, 180] });
  assert.deepEqual(parseSplit('2×60 → 120', ev), { ins: [60, 60], outs: [120] });
  assert.equal(parseSplit('Iron Plate', ev), null);
  assert.equal(parseSplit('480 into', ev), null);
});

test('drawn without gaps', () => {
  const d = design([120, 120, 120, 120], [80, 80, 80, 80, 80, 40, 20, 20]);
  const svg = splitSVG(d.graph, v => String(+v.toFixed(2)));
  assert.ok(!svg.includes('NaN') && !svg.includes('undefined'));
  assert.equal((svg.match(/class="sp-e/g) || []).length, d.graph.edges.length);
  // every box inside the drawing, the first one too
  const [W, H] = svg.match(/viewBox="0 0 (\S+) (\S+)"/).slice(1).map(Number);
  for (const [, x, y, w, h] of svg.matchAll(/<rect[^>]* x="(\S+)" y="(\S+)" width="(\S+)" height="(\S+)"/g)) assert.ok(+x >= 0 && +y >= 0 && +x + +w <= W && +y + +h <= H, `${x},${y} ${w}×${h} in ${W}×${H}`);
});

test('feeding n machines: a pattern that repeats', () => {
  const nine = feedPattern(270, 9);                 // 3 ways, then each 3 ways: 9 belts of 30
  assert.deepEqual(nine.splits, [3, 3]); assert.equal(nine.spare, 0); assert.equal(nine.splitters, 4); assert.equal(nine.each, 30);
  const ten = feedPattern(400, 10);                 // 12 ends, 2 looped back: each carries 40, the start 480
  assert.deepEqual(ten.splits, [2, 2, 3]); assert.equal(ten.spare, 2); assert.equal(ten.load, 480); assert.equal(ten.splitters, 7);
  assert.equal(feedPattern(480, 16).splitters, 15);
});

// ── Bands between factories ──
const flows = [
  { from: 'oil', to: 'cat', item: 'Plastic', rate: 40 },
  { from: 'oil', to: 'cat', item: 'Rubber', rate: 20 },
  { from: 'cat', to: 'oil', item: 'Quickwire', rate: 60 },
  { from: 'oil', to: 'iron', item: 'Fuel', rate: 10 },
];
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('stripes sit side by side across the band, centred, as wide as their rates', () => {
  const items = flows.filter(f => f.to !== 'iron' && f.rate > 0);
  const p = [0, 0], q = [100, 0];                 // horizontal: across = y
  const { width, stripes } = bandStripes(p, q, items, 0.5);
  near(width, 60);                                // 120/min × 0.5 px
  assert.equal(stripes.length, 3);
  near(stripes[0].y1 - stripes[0].w / 2, -width / 2);           // first edge on one side
  near(stripes.at(-1).y1 + stripes.at(-1).w / 2, width / 2);    // last on the other
  for (let i = 1; i < stripes.length; i++)                      // touching, no gaps or overlaps
    near(stripes[i - 1].y1 + stripes[i - 1].w / 2, stripes[i].y1 - stripes[i].w / 2);
  stripes.forEach(s => { near(s.x1, 0); near(s.x2, 100); near(s.y1, s.y2); });   // parallel to the band
  // a diagonal band: every stripe parallel, the band as wide as before
  const d = bandStripes([0, 0], [30, 40], items, 0.5);
  d.stripes.forEach(s => near((s.x2 - s.x1) * 40 - (s.y2 - s.y1) * 30, 0, 1e-6));
  const s0 = d.stripes[0], sN = d.stripes.at(-1);
  near(Math.hypot(sN.x1 - s0.x1, sN.y1 - s0.y1) + (s0.w + sN.w) / 2, d.width, 1e-6);
  // thin flows still show
  assert.ok(bandStripes(p, q, [{ item: 'x', rate: 0.1 }], 0.5).stripes[0].w >= 2);
});

test('the fullest band is at most maxPx wide', () => {
  near(bandScale([{ total: 120 }, { total: 10 }], 30) * 120, 30);
  assert.equal(bandScale([{ total: 5 }], 30), 1);   // never wider than 1 px per item/min
});


// ── Manifolds ──
test('a manifold fills from the front, then levels out at 100%', () => {
  const needs = Array(6).fill(30);                       // 6 machines, 30/min each, the belt brings 180
  const r = simulateFill(manifoldTree(needs), 180, { hold: 50 });
  assert.ok(Number.isFinite(r.t) && r.t > 30, `fills in ${r.t} s`);
  assert.ok(r.first < r.t, 'the first runs long before the last');
  // a bigger slot to fill takes longer
  assert.ok(simulateFill(manifoldTree(needs), 180, { hold: 100 }).t > r.t);
  // short of what they take: never all at 100%, by how much
  const s = simulateFill(manifoldTree(needs), 150, { hold: 50, max: 900 });
  assert.equal(s.t, Infinity); assert.equal(s.short, 30);
});

test('an early split into equal groups fills sooner; uneven groups still level out', () => {
  const needs = Array(6).fill(30);
  const one = simulateFill(manifoldTree(needs), 180, { hold: 50 }).t;
  const g = groupTree(needs, [3, 3]);
  assert.equal(g.splitters, 1); assert.equal(g.bal.loop, 0);
  const two = simulateFill(g.node, 180, { hold: 50 }).t;
  assert.ok(two < one, `${two} < ${one}`);
  const uneven = simulateFill(groupTree(Array(5).fill(30), [3, 2]).node, 150, { hold: 50 }).t;
  assert.ok(Number.isFinite(uneven), 'the smaller group backs up, the splitter sends the rest on: all at 100%');
  assert.deepEqual(evenSplit(6), [2, 3]); assert.deepEqual(evenSplit(4), [2, 2]); assert.equal(evenSplit(5), null);
  assert.equal(groupTree(Array(12).fill(10), [3, 3, 3, 3]).splitters, 3);   // 1→2, then each 1→2
});

test('the planner splits by itself to fill within any limit — a balancer when the groups aren\'t 2s and 3s', () => {
  const six = [{ per: 30, hold: 50 }];
  const r = planGroups(6, six, 1e9);
  assert.equal(r.k, 1, 'within the limit already: one manifold');
  const want = planGroups(6, six, r.now * 0.7);
  assert.ok(want.t <= r.now * 0.7, JSON.stringify(want));
  assert.deepEqual(want.sizes, [3, 3]);
  // 10 assemblers on a slow item, 5 minutes: no plain manifold gets there, the split does
  const ten = [{ per: 3, hold: 100 }, { per: 12, hold: 200 }];
  const p = planGroups(10, ten, 300);
  assert.ok(p.t <= 300, JSON.stringify(p));
  assert.ok(p.now > 3600, 'one manifold: over an hour');
  // 5 groups of 2: split to 6, one output looped back by a merger
  assert.deepEqual(p.sizes, [2, 2, 2, 2, 2]);
  assert.deepEqual(balancer(5), { k: 5, m: 6, ways: [2, 3], splitters: 3, loop: 1, mergers: 1 });
  // any limit, even none to spare: a group per machine — all at once
  assert.equal(planGroups(7, [{ per: 30, hold: 100 }], 0).t, 0);
  // more than a belt: at least a group a belt
  assert.ok(planGroups(8, six, 1e9, 2).k >= 2);
});

test('a split that would need a faster belt for its loop gives way to one that does not', () => {
  const ins = [{ per: 4, hold: 50 }], n = 30;
  const t5 = simulateFill(groupTree(Array(n).fill(4), groupSizes(n, 5)).node, 120, { hold: 50 }).t;
  const plain = planGroups(n, ins, t5 + 1, 1);
  assert.equal(plain.k, 5);                         // fewest groups: 5 of 6, one output looped back
  const score = (k, bal) => (bal.loop ? 1000 : 0) + bal.splitters + bal.mergers + k / 2;
  const cheap = planGroups(n, ins, t5 + 1, 1, { score });
  assert.ok(cheap.t <= t5 + 1 && cheap.bal.loop === 0, JSON.stringify(cheap));
  assert.equal(cheap.k, 6);                         // 6 of 5: 1→2 then 1→3, exact, nothing looped
  // uneven groups on exact shares are no good: the small ones bank, the big ones starve
  assert.ok(simulateFill(groupTree(Array(10).fill(12), [2, 2, 2, 2, 1, 1]).node, 120, { hold: 200 }).t > 600);
});

test('a factory comes up stage by stage: a block waits for the one upstream, and for the belt', () => {
  // smelters: ore from outside → ingots; constructors: ingots → rods, rods away to storage
  const smelt = { n: 4, ins: [{ item: 'ore', per: 30, hold: 100 }], outs: { ingot: 30 }, outHold: { ingot: 100 } };
  const rods = { n: 8, ins: [{ item: 'ingot', per: 15, hold: 100 }], outs: { rod: 15 }, outHold: { rod: 200 } };
  const feeds = [{ to: 0, item: 'ore', from: -1, rate: 120 }, { to: 1, item: 'ingot', from: 0, share: 1 }, { to: -1, item: 'rod', from: 1, share: 1 }];
  const r = simulateFactory([smelt, rods], feeds);
  const alone = simulateFill(manifoldTree(Array(4).fill(30)), 120, { hold: 100 }).t;
  assert.ok(Number.isFinite(r.t) && r.done[0] <= r.t && r.done[1] === r.t, JSON.stringify(r));
  assert.ok(Math.abs(r.done[0] - alone) <= 2, `the first block alone: ${r.done[0]} ≈ ${alone}`);
  assert.ok(r.done[1] > r.done[0], 'the rods wait for the ingots');
  // split exactly (a group each), the rods keep pace: at 100% soon after the smelters
  const ex = (b, k) => ({ ...b, ins: [{ ...b.ins[0], sizes: Array(k).fill(1) }] });
  const split = simulateFactory([ex(smelt, 4), ex(rods, 8)], feeds);
  assert.ok(split.t <= 2, JSON.stringify(split));
  // 60 m of Mk.1 belt (1.2 m/s) between them: the rods start 50 s later
  const far = simulateFactory([ex(smelt, 4), ex(rods, 8)], feeds.map(f => (f.item === 'ingot' ? { ...f, delay: 50 } : f)));
  assert.ok(Math.abs(far.done[1] - 50) <= 2, JSON.stringify(far));
  // and each block's batch time on top (smelting 2 s, rods 4 s): what it makes comes out a batch after it
  // starts — down a chain every stage adds its own, belt and batch
  const screws = { n: 8, ins: [{ item: 'rod', per: 10, hold: 100, sizes: Array(8).fill(1) }], outs: { screw: 40 }, outHold: { screw: 500 } };
  const chain = [{ to: 0, item: 'ore', from: -1, rate: 120 }, { to: 1, item: 'ingot', from: 0, share: 1, delay: 10, lag: 2 },
                 { to: 2, item: 'rod', from: 1, share: 2 / 3, delay: 10, lag: 4 }, { to: -1, item: 'rod', from: 1, share: 1 / 3 }, { to: -1, item: 'screw', from: 2, share: 1 }];
  const c3 = simulateFactory([ex(smelt, 4), ex(rods, 8), screws], chain);
  assert.ok(c3.done[1] >= 12 - 1e-6 && c3.done[2] >= 26 - 1e-6 && c3.t === Math.max(...c3.done), JSON.stringify(c3));
  const noLag = simulateFactory([ex(smelt, 4), ex(rods, 8), screws], chain.map(f => ({ ...f, lag: 0 })));
  assert.ok(Math.abs(c3.done[2] - noLag.done[2] - 6) <= 1, `both batches add: ${c3.done[2]} vs ${noLag.done[2]}`);
  // a machine starts once it holds what one craft takes (not a stack): 10 a craft at 60/min in, 10 s
  const one = { n: 1, ins: [{ item: 'ore', per: 60, hold: 100, req: 10 }], outs: { ingot: 60 }, outHold: { ingot: 100 } };
  const st = simulateFactory([one], [{ to: 0, item: 'ore', from: -1, rate: 120 }, { to: -1, item: 'ingot', from: 0, share: 1 }]);
  assert.ok(Math.abs(st.t - 5) <= 0.1, `at 120/min, 10 in 5 s: ${st.t}`);
  // somersloops: a machine's output against the block's (wo), its input still by its clock — the looped
  // machine at the front of the manifold, the one that runs first, sends more from the start
  const amp = wo => ({ n: 4, ins: [{ item: 'ore', per: 30, hold: 100 }], outs: { ingot: 30 }, outHold: { ingot: 100 }, wo });
  const user = { n: 1, ins: [{ item: 'ingot', per: 100, hold: 100 }], outs: { rod: 100 }, outHold: { rod: 100 } };
  const two = [{ to: 0, item: 'ore', from: -1, rate: 120 }, { to: 1, item: 'ingot', from: 0, share: 5 / 6 }, { to: -1, item: 'ingot', from: 0, share: 1 / 6 },
               { to: -1, item: 'rod', from: 1, share: 1 }];
  const front = simulateFactory([amp([2.5, 0.5, 0.5, 0.5]), user], two), back = simulateFactory([amp([0.5, 0.5, 0.5, 2.5]), user], two);
  assert.ok(front.done[1] < back.done[1] - 1, `looped first: ${front.done[1]} < ${back.done[1]}`);
  assert.ok(front.done[1] < 5, `the looped machine at the front (75/min of the 105 made from the start) covers it at once: ${front.done[1]}`);
  // loaded by hand with a craft's worth, it runs from the start
  const loaded = simulateFactory([{ ...one, ins: [{ ...one.ins[0], prime: 10 }] }], [{ to: 0, item: 'ore', from: -1, rate: 120 }, { to: -1, item: 'ingot', from: 0, share: 1 }]);
  assert.ok(loaded.t <= 0.05, `primed: ${loaded.t}`);
  // short of what it takes: never
  assert.equal(simulateFactory([smelt], [{ to: 0, item: 'ore', from: -1, rate: 100 }, { to: -1, item: 'ingot', from: 0, share: 1 }], { max: 600 }).t, Infinity);
});

test('what can\'t leave backs up into the output slots: a stack each, then the machines stop', () => {
  // ingots go nowhere: each smelter fills its output slot (100) at 30/min — 200 s — and stops
  const smelt = { n: 2, ins: [{ item: 'ore', per: 30, hold: 100, sizes: [1, 1] }], outs: { ingot: 30 }, outHold: { ingot: 100 } };
  const r = simulateFactory([smelt], [{ to: 0, item: 'ore', from: -1, rate: 60 }], { max: 600 });
  assert.equal(r.t, Infinity, 'never all at 100%: it stops');
  // a belt that takes only half: the slots fill (2 × 100 at 30/min spare → 400 s), then they run at half
  const half = simulateFactory([smelt], [{ to: 0, item: 'ore', from: -1, rate: 60 }, { to: -1, item: 'ingot', from: 0, share: 1, cap: 30 }], { max: 1200 });
  assert.equal(half.t, Infinity);
});

test('fluids fill their tanks too: a pipe manifold fills from the front as a belt\'s does, a tank (50 m³) each', () => {
  // 4 refineries take 30 m³/min of crude each; 150/min comes in (30 spare): the front fills first
  const ref = fluid => ({ n: 4, ins: [{ item: 'crude', per: 30, hold: 50, fluid }], outs: { rubber: 20 }, outHold: { rubber: 200 } });
  const feeds = [{ to: 0, item: 'crude', from: -1, rate: 150 }, { to: -1, item: 'rubber', from: 0, share: 1 }];
  const r = simulateFactory([ref(true)], feeds);
  assert.ok(r.t > 0 && isFinite(r.t), String(r.t));
  assert.equal(r.t, simulateFactory([ref(false)], feeds).t, 'the same as a belt\'s');
  // short: never
  assert.equal(simulateFactory([ref(true)], [{ ...feeds[0], rate: 100 }, feeds[1]], { max: 300 }).t, Infinity);
});

test('a byproduct into its own input (a Blender\'s acid) comes up; one taken only far down backs up and stops it', () => {
  // 10 Blenders take 40 acid each and give 10 back: 300/min from outside, the rest their own
  const bl = { n: 10, ins: [{ item: 'acid', per: 40, hold: 50, fluid: true }], outs: { cell: 25, acid: 10 }, outHold: { cell: 200, acid: 50 } };
  const r = simulateFactory([bl], [{ to: 0, item: 'acid', from: -1, rate: 300 }, { to: 0, item: 'acid', from: 0, share: 1 }, { to: -1, item: 'cell', from: 0, share: 1 }]);
  assert.ok(isFinite(r.t), JSON.stringify(r));
  // a chain whose first block also makes x, taken only 10 stages down: x backs up, the first block stops,
  // the chain starves and never reaches the block that would take it — as in the game
  const n = 12, blocks = Array.from({ length: n }, (_, i) => ({ n: 8, ins: [{ item: `i${i}`, per: 30, hold: 100 }, ...(i === 10 ? [{ item: 'x', per: 10, hold: 100 }] : [])],
    outs: { [`i${i + 1}`]: 30, ...(i ? {} : { x: 10 }) }, outHold: { [`i${i + 1}`]: 100, x: 100 } }));
  const feeds = [{ to: 0, item: 'i0', from: -1, rate: 240 }, ...blocks.slice(1).map((_, i) => ({ to: i + 1, item: `i${i + 1}`, from: i, share: 1, delay: 10, cap: 780 })),
    { to: -1, item: `i${n}`, from: n - 1, share: 1 }, { to: 10, item: 'x', from: 0, share: 1, delay: 30, cap: 780 }];
  assert.equal(simulateFactory(blocks, feeds).t, Infinity);
});

test('a loop with nothing from outside (canisters) never starts empty; primed — a stack in each of its machines — it does', () => {
  // packagers fill canisters with water; unpackagers empty them: fuel out, canisters back
  const pack = full => ({ n: 4, ins: [{ item: 'water', per: 60, hold: 50, fluid: true }, { item: 'can', per: 60, hold: 100, full }], outs: { pw: 60 }, outHold: { pw: 100 } });
  const unp = full => ({ n: 4, ins: [{ item: 'pw', per: 60, hold: 100, full }], outs: { fuel: 60, can: 60 }, outHold: { fuel: 50, can: 100 } });
  const feeds = [{ to: 0, item: 'water', from: -1, rate: 240, delay: 1 }, { to: 1, item: 'pw', from: 0, share: 1, delay: 10, cap: 480 },
    { to: 0, item: 'can', from: 1, share: 1, delay: 10, cap: 480 }, { to: -1, item: 'fuel', from: 1, share: 1 }];
  assert.equal(simulateFactory([pack(false), unp(false)], feeds, { max: 3600 }).t, Infinity);
  assert.ok(isFinite(simulateFactory([pack(true), unp(true)], feeds, { max: 3600 }).t));
});

test('two backed-up belts into one block: taken from in turn, settled quickly (no flip-flopping between them)', () => {
  const mk = { n: 4, ins: [{ item: 'ore', per: 30, hold: 100 }], outs: { x: 30 }, outHold: { x: 100 } };
  const use = { n: 6, ins: [{ item: 'x', per: 20, hold: 100 }], outs: { y: 20 }, outHold: { y: 100 } };
  const feeds = [{ to: 0, item: 'ore', from: -1, rate: 120 }, { to: 1, item: 'ore', from: -1, rate: 120 },
    { to: 2, item: 'x', from: 0, share: 1, delay: 8, cap: 480 }, { to: 2, item: 'x', from: 1, share: 1, delay: 12, cap: 480 }, { to: -1, item: 'y', from: 2, share: 1 }];
  const t0 = performance.now(), r = simulateFactory([mk, mk, use], feeds, { max: 3600 });
  assert.ok(performance.now() - t0 < 500, 'quick');
  assert.equal(r.done[0], Infinity, 'makes 240, 120 taken: the rest backs up and the makers slow — as in the game');
});

test('a pipe manifold is a belt\'s: it fills from the front, the fastest machine first — the same times, item for item', () => {
  // one at 34/min, then twelve at 30, fed exactly what they take
  const needs = [34, ...Array(12).fill(30)], avg = 394 / 13;
  const run = fluid => simulateFactory([{ n: 13, w: needs.map(v => v / avg), ins: [{ item: 'x', per: avg, hold: 50, fluid }], outs: {} }],
    [{ to: 0, item: 'x', from: -1, rate: 394 }], { max: 4 * 3600 }).t;
  assert.equal(run(true), run(false));
  assert.ok(isFinite(run(true)));
  // split early into 13 groups: the fast one ahead of the split, the balancer shares the rest exactly
  const t = feedTree(needs, Array(13).fill(1));
  assert.equal(t.s[0].m, 34);
  const split = fluid => simulateFactory([{ n: 13, w: needs.map(v => v / avg), ins: [{ item: 'x', per: avg, hold: 50, fluid, sizes: Array(13).fill(1) }], outs: {} }],
    [{ to: 0, item: 'x', from: -1, rate: 394 }], { max: 4 * 3600 }).t;
  assert.ok(isFinite(split(true)), 'a balancer alone would give it 1/13 — 30.3 of its 34, for good');
  assert.equal(split(true), split(false));
});

test('splitting and merging as built: a balancer is its tree of 2- and 3-way splitters; out of the factory takes the overflow', () => {
  const g = groupTree(Array(6).fill(10), Array(6).fill(1)).node;          // 1→2, then each 1→3
  assert.equal(g.s.length, 2); assert.equal(g.s[0].s.length, 3);
  // a block makes 60: 20 to a block here, the rest out — the block here gets its fill first, as if out weren't there
  const mk = { n: 2, ins: [{ item: 'ore', per: 30, hold: 100 }], outs: { x: 30 }, outHold: { x: 100 } };
  const use = { n: 2, ins: [{ item: 'x', per: 10, hold: 100 }], outs: {} };
  const base = [{ to: 0, item: 'ore', from: -1, rate: 60 }, { to: 1, item: 'x', from: 0, share: 1 / 3, delay: 5, cap: 480 }];
  const withOut = simulateFactory([mk, use], [...base, { to: -1, item: 'x', from: 0, share: 2 / 3 }]).done[1];
  assert.equal(withOut, simulateFactory([mk, use], [...base, { to: -1, item: 'x', from: 0, share: 2 / 3, cap: 0.001 }]).done[1]);
});

test('one block feeding two that take 250 and 150: a 5:3 ratio balancer is up at once; split evenly, one waits on the other filling', () => {
  const mk = { n: 4, ins: [{ item: 'ore', per: 100, hold: 100, sizes: [1, 1, 1, 1] }], outs: { x: 100 }, outHold: { x: 100 } };
  const a = { n: 5, ins: [{ item: 'x', per: 50, hold: 100, sizes: [1, 1, 1, 1, 1] }], outs: {} }, b = { n: 3, ins: [{ item: 'x', per: 50, hold: 100, sizes: [1, 1, 1] }], outs: {} };
  const feeds = w => [{ to: 0, item: 'ore', from: -1, rate: 400 }, { to: 1, item: 'x', from: 0, delay: 5, cap: 780, weight: w[0] }, { to: 2, item: 'x', from: 0, delay: 5, cap: 780, weight: w[1] }];
  const ratio = simulateFactory([mk, a, b], feeds([5, 3])).t, even = simulateFactory([mk, a, b], feeds([1, 1])).t;
  assert.ok(ratio < 30, String(ratio)); assert.ok(even > 5 * ratio, `${even} vs ${ratio}`);
});

test('a splitter with a full Mk.4 belt in, two Mk.3s and a Mk.1 out: the Mk.1 takes its 60, the Mk.3s 210 each', () => {
  const mk = { n: 4, ins: [{ item: 'ore', per: 120, hold: 100, sizes: [1, 1, 1, 1] }], outs: { x: 120 }, outHold: { x: 100 } };
  const use = per => ({ n: 1, ins: [{ item: 'x', per, hold: 100 }], outs: {} });
  const feeds = [{ to: 0, item: 'ore', from: -1, rate: 480 }, { to: 1, item: 'x', from: 0, delay: 5, cap: 270 },
    { to: 2, item: 'x', from: 0, delay: 5, cap: 270 }, { to: 3, item: 'x', from: 0, delay: 5, cap: 60 }];
  const r = simulateFactory([mk, use(210), use(210), use(60)], feeds);
  assert.ok(r.t < 30, String(r.t));
});

test('a dedicated line merged with an import: a priority merger uses it up first — merged in turn, it backs up and stops', () => {
  // the line makes 40/min, all for the block taking 60; 100/min comes in too
  const line = { n: 2, ins: [{ item: 'ore', per: 20, hold: 100 }], outs: { x: 20 }, outHold: { x: 100 } };
  const use = { n: 2, ins: [{ item: 'x', per: 30, hold: 100 }], outs: {} };
  const feeds = priority => [{ to: 0, item: 'ore', from: -1, rate: 40 }, { to: 1, item: 'x', from: 0, share: 1, delay: 5, cap: 480, priority },
    { to: 1, item: 'x', from: -1, rate: 100, delay: 5, cap: 480 }];
  assert.equal(simulateFactory([line, use], feeds(false), { max: 3600 }).done[0], Infinity, 'in turn: 30 of its 40 taken, the rest backs up');
  assert.ok(isFinite(simulateFactory([line, use], feeds(true), { max: 3600 }).done[0]));
});

test('each machine at its own clock: what it takes and makes, and the slow one last', () => {
  // 3 smelters at 100% and one at 40% (of the average 85%): they make what their clocks say
  const w = [100, 100, 100, 40].map(c => c / 85);
  const smelt = { n: 4, w, ins: [{ item: 'ore', per: 25.5, hold: 100, sizes: [1, 1, 1, 1] }], outs: { ingot: 25.5 }, outHold: { ingot: 100 } };
  const ore = 25.5 * 4;
  const r = simulateFactory([smelt], [{ to: 0, item: 'ore', from: -1, rate: ore }, { to: -1, item: 'ingot', from: 0, share: 1 }]);
  assert.ok(Number.isFinite(r.t), JSON.stringify(r));
  // a manifold: the slow one first fills sooner — it banks its stack quickly and lets the rest through
  const needs = w.map(v => 25.5 * v);
  const last = simulateFill(manifoldTree(needs), ore, { hold: 100 }).t;
  const first = simulateFill(manifoldTree([...needs].reverse()), ore, { hold: 100 }).t;
  assert.ok(first < last, `slow one first ${first} s < last ${last} s`);
  // equal shares can't be exact on unequal machines: a split per machine takes minutes, not none —
  // so a line that can, runs its machines at one even clock
  const p = planGroups(4, [{ per: 25.5, hold: 100, needs }], 60, 1);
  assert.ok(!(p.t <= 60), JSON.stringify(p));
  assert.equal(planGroups(4, [{ per: 25.5, hold: 100 }], 0, 1).t, 0, 'even: exact at once');
});

test('a big factory simulates quickly: 600 machines, hours of start-up, in well under a second or two', () => {
  // 12 blocks of 50 in a chain, each a manifold that takes hours to fill — the slow case it once was
  const blocks = Array.from({ length: 12 }, (_, i) => ({ n: 50, ins: [{ item: `i${i}`, per: 10, hold: 100 }], outs: { [`i${i + 1}`]: 10 }, outHold: { [`i${i + 1}`]: 100 } }));
  const feeds = [{ to: 0, item: 'i0', from: -1, rate: 500 }, ...blocks.slice(1).map((_, i) => ({ to: i + 1, item: `i${i + 1}`, from: i, share: 1, delay: 20 })),
    { to: -1, item: 'i12', from: 11, share: 1 }];
  const t0 = performance.now();
  simulateFactory(blocks, feeds);
  const ms = performance.now() - t0;
  assert.ok(ms < 3000, `${Math.round(ms)} ms`);
});
