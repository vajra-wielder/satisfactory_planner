/**
 * floors.js — the floor planner's window, and the build guide.
 *
 * The plan's lines beside the floors: drop one on a floor for a block of its
 * machines, drag it (1 m steps), turn it, set how many machines and how many to a
 * row, move it to another floor; drop it again for the rest. A belt or a lift drags
 * through a point, a dock clicks from belt to truck to train.
 *
 * Saved with the factory (SC.floor_layout): undoable, saved by itself. What it shows
 * is worked out in floor-plan.js, and laid out in floor-lay.js.
 */
import { RESULT, SC, itemName, FLUIDS, LOGISTICS, BUILT, mCol, MABBR, setLogistics, setResult, fetchScenario } from './state.js';
import { itemColor, balancer } from './geometry.js';
import { rname } from './ui.js';
import { carrier, FOUND, BELT_LAYER, esc, num, CUR, onFloor, layout, lines, lineOf, evenable, clocksOf, wsum, placed, shape, autoCols, split, manifold, links, setBoard, station, outsideFloors, DIST, viaKey, holdSplits, factory, GRIDS, plan, sorters, partsOf } from './floor-plan.js';
import { autoLay, nextId, tick, tidy, roomier, layoutFrom } from './floor-lay.js';

const $ = id => document.getElementById(id);
// a block's label, cut to the width it has (about 5.5 px a character)
const fitLabel = (px, t) => { const n = Math.max(4, Math.floor(px / 5.5)); return esc(t.length > n ? t.slice(0, n - 1) + '…' : t); };
const sizesTxt = z => { const c = {}; z.forEach(x => { c[x] = (c[x] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[0] - a[0]).map(([x, k]) => `${k}×${x}`).join(' + '); };
const secs = t => (!isFinite(t) ? 'over 4 h' : t < 90 ? `${Math.round(t)} s` : `${(t / 60).toFixed(t < 600 ? 1 : 0)} min`);
// a dedicated block, in words: its clock, and where all of it goes
const dedTxt = b => {
  if (!b.clock) return '';
  const to = t => { const o = layout().blocks.find(x => x.tag === t || x.line === t); return o ? `${rname(lineOf(o.line))}${o.clock ? ` (its ${o.count}-machine block)` : ''}` : t; };
  return `, every machine at ${num(b.clock)}%${b.ded ? ` — all its ${Object.entries(b.ded).map(([it, t]) => `${esc(itemName(it))} to ${[].concat(t).map(x => esc(to(x))).join(' and ')}`).join(', ')}` : ' — what goes out of the factory'}`;
};

let SEL = null, K = 6;                    // the block picked, px per metre
let DRAG = false;                         // a block is being dragged: no routing till it's let go
let FOCUS = null;                         // the item whose belts, pipes and lifts are picked out (a click on one)
let PADX = 34, TOP = 64;                  // the drawing's margins (room for stations outside the floors)
const GAPF = 14;                         // metres between floors side by side
const margins = () => { PADX = 34 + 14 * K; TOP = 50 + 14 * K; };
// where each floor starts in the drawing, in metres from the left
const offsets = () => { let o = 0; return layout().floors.map(f => { const x = o; o += f.w * FOUND + GAPF; return x; }); };
// the floor under a point of the drawing (metres from its left), and where on it
const floorAt = gx => { const O = offsets(); let fi = 0; O.forEach((o, i) => { if (gx >= o - GAPF / 2) fi = i; }); return [fi, gx - O[fi]]; };

function changed() {
  document.dispatchEvent(new Event('layout-changed'));   // saved by itself, undoable
  draw();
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
  onFloor(0); SEL = null; fit(); changed();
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
  onFloor(Math.min(CUR, layout().floors.length - 1));
  fit();
  draw();
  fetch('/api/blackboard').then(r => r.json()).then(d => { setBoard(d); draw(); }).catch(() => {});   // its routes: how docks are served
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
  onFloor(Math.min(CUR, L.floors.length - 1));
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
  $('fl-mv').addEventListener('change', e => { SEL.floor = +e.target.value; onFloor(SEL.floor); changed(); });
  $('fl-del').addEventListener('click', () => { L.blocks.splice(L.blocks.indexOf(SEL), 1); SEL = null; changed(); });
}

function wire(m) {
  $('fl-x').addEventListener('click', close);
  m.addEventListener('mousedown', e => { if (e.target === m) close(); });
  // a floor's tab: the one the size boxes set, brought into view
  $('fl-tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    onFloor(+b.dataset.f); SEL = null; draw();
    $('fl-view').scrollTo({ left: Math.max(0, PADX + offsets()[CUR] * K - 30), behavior: 'smooth' });
  });
  $('fl-add').addEventListener('click', () => { const L = layout(); L.floors.push({ ...L.floors[L.floors.length - 1] }); onFloor(L.floors.length - 1); changed(); });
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
    L.blocks = []; L.floors = [L.floors[0]]; onFloor(0); SEL = null; changed();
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
    onFloor(fi);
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
      if (f) onFloor(+f.dataset.f);
      if (SEL || f || FOCUS) { SEL = null; FOCUS = null; draw(); }
      return;
    }
    e.preventDefault();
    const b = layout().blocks[+g.dataset.b];
    SEL = b; onFloor(b.floor); FOCUS = null;
    const [gx0, y0] = at(e), gdx = gx0 - offsets()[b.floor] - b.x, gdy = y0 - b.y;
    let moved = false;
    holdSplits(factory()); DRAG = true;
    const move = ev => {
      const [gx, y] = at(ev), [fi, x] = floorAt(gx);
      const nx = Math.round(x - gdx), ny = Math.round(y - gdy);
      if (nx === b.x && ny === b.y && fi === b.floor) return;
      b.x = nx; b.y = ny; b.floor = fi; onFloor(fi); moved = true;
      draw();
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      holdSplits(null); DRAG = false;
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
