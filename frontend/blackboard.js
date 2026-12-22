/**
 * blackboard.js — the Blackboard: logistics between factories. Loaded the first
 * time it opens; its Map tab is map.js's.
 *
 * Between factories: every saved scenario is a black box showing only what it
 * imports and exports (from its last plan), where its imports come from and
 * how much of its outputs others take ("From factories" in each scenario —
 * those joins are drawn as routes). Join factories with routes — train,
 * truck, tractor or drone, each with its round trip time — and plan the network: which
 * recipe runs where, what crosses each path and what that takes, what each
 * factory draws, and what the leftovers could still make (network.py).
 * Clicking a factory's name opens it.
 *
 * Items: every item across the factories — who makes it, who takes it,
 * what's stored (change it here, for any factory) and what's still free.
 * (Splitting belts inside a factory is the find box's: "480 into 3 x 160".)
 */
import { itemName, RECIPES, fetchFactoryOutputs, setStored, mapNode } from './state.js';
import { onChain, chainHTML } from './ui.js';
import { bandStripes, bandScale, itemColor as colorOf } from './geometry.js';
import { GEO_MW, mountMapView } from './map.js';

let DATA = null;          // { factories, fluids, transport }
let LAYOUT = { positions: {}, routes: [] };
let FLUIDS = new Set();
let NET = null;           // last network plan
const STORE = '@storage';
let onOpenFactory = () => {};
let saveTimer = null;

const $ = id => document.getElementById(id);
const fmt = v => (Math.abs(v - Math.round(v)) < 1e-3 ? Math.round(v) : +v.toFixed(2)).toLocaleString();
const recipeName = k => (RECIPES[k]?.display || k.replace(/_/g, ' ')).replace(/^Alternate:\s*/, 'Alt: ');
// Vehicles between factories (belts and pipes stay inside them); each route's
// time is one vehicle's round trip
const MODES = { train: 'Train', truck: 'Truck', tractor: 'Tractor', drone: 'Drone' };
const LOAD_UNIT = { train: 'freight cars', truck: 'trucks', tractor: 'tractors', drone: 'drones' };
// What a planned route takes: the vehicles (or cars) its heavier way keeps
// busy, the stations at each end, and for drones the batteries — an estimate
// (24,000 MJ a trip plus 12 MJ a metre between the ports, 6,000 MJ a battery)…
const ceil = v => Math.ceil(v - 1e-6);

// A path: stops one vehicle runs in order — out and back along a line
// (A→B→C→B→A), or round a loop (A→B→C→D→A); any stop loads for any other
// (network.py's legs and _hops, the same here)…
const stopsOf = rt => rt.stops || [rt.a, rt.b];
const looped = rt => !!rt.loop && stopsOf(rt).length > 2;
function legsOf(rt) {
  const st = stopsOf(rt), fwd = st.slice(1).map((b, i) => [st[i], b]);
  return looped(rt) ? [...fwd, [st[st.length - 1], st[0]]] : [...fwd, ...[...fwd].reverse().map(([a, b]) => [b, a])];
}
function hopsOf(rt, src, dst) {
  const st = stopsOf(rt), i = st.indexOf(src), j = st.indexOf(dst);
  if (i < 0 || j < 0 || i === j) return [];
  if (looped(rt)) { const n = st.length; return Array.from({ length: (j - i + n) % n }, (_, k) => (i + k) % n); }
  const n = st.length - 1;
  return j > i ? Array.from({ length: j - i }, (_, k) => i + k) : Array.from({ length: i - j }, (_, k) => 2 * n - i + k);
}
const pathName = rt => {
  const ns = stopsOf(rt).map(k => factory(k)?.name || k);
  return looped(rt) ? [...ns, ns[0]].join(' → ') : ns.join(' ⇄ ');
};
// the first path with both on it (what the factories declare goes on it)
const pathOn = (a, b) => LAYOUT.routes.findIndex(r => stopsOf(r).includes(a) && stopsOf(r).includes(b));

// What a path's flows keep busy, as the network plan counts it: per kind of
// car, the heaviest leg's loads (one per round trip) — for the declared flows
function declaredLoad(rt, flows) {
  const v = DATA?.vehicles?.[rt.mode] || DATA?.vehicles?.train || { stacks: 32 };
  const L = legsOf(rt), per = L.map(() => ({ solid: 0, fluid: 0 }));
  flows.forEach(f => {
    const fluid = FLUIDS.has(f.item);
    if (fluid && !v.fluid) return;
    const c = fluid ? rt.trip_min / v.fluid : rt.trip_min / (v.stacks * (DATA?.stacks?.[f.item] || 100));
    hopsOf(rt, f.from, f.to).forEach(h => { per[h][fluid ? 'fluid' : 'solid'] += f.rate * c; });
  });
  const cars = { solid: Math.max(0, ...per.map(x => x.solid)), fluid: Math.max(0, ...per.map(x => x.fluid)) };
  return { ...rt, cars, load: cars.solid + cars.fluid, legs: L.map(([a, b], h) => ({ from: a, to: b, load: per[h].solid + per[h].fluid })) };
}

// Too much for one route: over this many cars (one train), vehicles or drones
const HEAVY = { train: 8, truck: 6, tractor: 6, drone: 4 };
const STK = it => DATA?.stacks?.[it] || 100;
// The heaviest thing on it, and a step the receiving factory runs on it that
// would ship lighter if it ran at the sending end instead
function heavy(rt, flows) {
  const v = vehicles(rt);
  const n = rt.mode === 'train' ? ceil((rt.cars?.solid || 0) + (rt.cars?.fluid || 0)) : ceil(rt.cars?.solid || 0);
  if (n <= HEAVY[rt.mode]) return null;
  const worst = flows.filter(f => !FLUIDS.has(f.item)).sort((a, b) => b.rate / STK(b.item) - a.rate / STK(a.item))[0];
  let tip = '';
  if (worst) {
    const cars = (io) => Object.entries(io || {}).reduce((s, [i, r]) => s + (FLUIDS.has(i) ? 0 : r / STK(i)), 0);
    const best = (factory(worst.to)?.recipes || []).map(k => RECIPES[k]).filter(r => r && worst.item in (r.inputs || {}))
      .map(r => ({ r, ratio: cars(r.outputs) / (cars(r.inputs) || 1) })).sort((a, b) => a.ratio - b.ratio)[0];
    if (best && best.ratio < 0.75) {
      const outs = Object.keys(best.r.outputs).filter(i => !FLUIDS.has(i)).map(itemName).join(' + ');
      tip = ` Run ${(best.r.display || '').replace(/^Alternate:\s*/i, 'Alt: ')} at ${nameOf(worst.from)} instead and ship ${outs}: about ${Math.round((1 - best.ratio) * 100)}% less to carry.`;
    }
  }
  return { short: `⚠ ${v.short}`, long: `Heavy: ${n} ${LOAD_UNIT[rt.mode]} busy${worst ? ` — mostly ${itemName(worst.item)} (${fmt(worst.rate)}/min)` : ''}.${tip}${NET ? '' : ' Plan network finds the lightest split.'}` };
}
// How far a vehicle goes one way: between the two ends, or half a path's whole run
function distance(rt) {
  let d = 0;
  for (const [a, b] of legsOf(rt)) {
    const p = factory(a)?.at, q = factory(b)?.at;
    if (!p || !q) return null;
    d += Math.hypot(p[0] - q[0], p[1] - q[1]);
  }
  return d / 2;
}
const km = d => (d < 1000 ? `${Math.round(d / 10) * 10} m` : `${(d / 1000).toFixed(1)} km`);
function vehicles(rt) {
  const cars = rt.cars || { solid: rt.load || 0, fluid: 0 }, d = distance(rt);
  const away = d == null ? '' : stopsOf(rt).length > 2 ? `A ${km(2 * d)} run round` : `${km(d)} apart`;
  if (rt.mode === 'train') {
    const f = ceil(cars.solid), l = ceil(cars.fluid), n = f + l;
    if (!n) return { short: '—', long: 'Nothing to carry.' };
    return { short: `1 train · ${n} car${n > 1 ? 's' : ''}`,
      long: `${[f && `${f} freight car${f > 1 ? 's' : ''}`, l && `${l} fluid car${l > 1 ? 's' : ''}`].filter(Boolean).join(' + ')} (${fmt(cars.solid + cars.fluid)} busy):
        one train of ${n}, or more trains of fewer cars; at each stop a ${[f && `freight platform per freight car`, l && `fluid platform per fluid car`].filter(Boolean).join(' and a ')}.${away ? ` ${away}.` : ''}` };
  }
  const n = ceil(cars.solid), unit = LOAD_UNIT[rt.mode];
  if (!n) return { short: '—', long: 'Nothing to carry.' };
  const one = unit.replace(/s$/, '');
  if (rt.mode === 'drone') {
    const perTrip = d == null ? null : 4 + d / 500, perMin = perTrip == null ? null : (cars.solid / rt.trip_min) * perTrip;
    return { short: `${n} drone${n > 1 ? 's' : ''}${perMin == null ? '' : ` · ${fmt(perMin)} batteries/min`}`,
      long: `${n} drone${n > 1 ? 's' : ''} (${fmt(cars.solid)} busy) — one drone port pair each.${perMin == null
        ? ' Batteries: open both factories\' nodes on the map so the distance is known.'
        : ` About ${fmt(perTrip)} batteries a trip, ${fmt(perMin)}/min (${away}; an estimate — the port shows the exact figure).`}` };
  }
  return { short: `${n} ${n > 1 ? unit : one}`, long: `${n} ${n > 1 ? unit : one} (${fmt(cars.solid)} busy), a ${one} station at each stop.${away ? ` ${away}.` : ''}` };
}
const HOLDS = { train: '32 stacks a freight car, 1,600 m³ a fluid car', truck: '48 stacks', tractor: '25 stacks', drone: '9 stacks; fluids packaged' };

export function initBlackboard({ onOpenFactory: open }) {
  onOpenFactory = open;
  $('btn-close-bb').addEventListener('click', closeBlackboard);
  document.querySelectorAll('#bb-tabs button').forEach(b =>
    b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('bb-plan').addEventListener('click', planNetwork);
  $('bb-items-q').addEventListener('input', renderItems);
  $('bb-items-back').addEventListener('click', () => showTab('factories'));
  window.addEventListener('resize', () => { if (isOpen()) drawRoutes(); });
}

const isOpen = () => $('bb-modal').classList.contains('show');

export function openBlackboard() {
  $('bb-modal').classList.add('show');
  fetch('/api/blackboard').then(r => r.json()).then(d => {
    DATA = d;
    FLUIDS = new Set(d.fluids || []);
    LAYOUT = { positions: {}, routes: [], geysers: [], ...(d.layout || {}) };
    // a factory gone leaves its paths; a path left with one stop goes
    LAYOUT.routes = (LAYOUT.routes || []).map(r => ({ ...r, stops: stopsOf(r).filter(k => factory(k)) }))
      .filter(r => r.stops.length > 1).map(r => ({ ...r, loop: looped(r) }));
    // A factory's "From factories" imports join it to where they come from
    let added = false;
    d.factories.forEach(f => (f.sources || []).forEach(src => {
      if (factory(src.factory) && pathOn(src.factory, f.key) < 0) {
        LAYOUT.routes.push({ stops: [src.factory, f.key], loop: false, mode: 'train', trip_min: 4 });
        added = true;
      }
    }));
    if (added) save();
    renderFactories();
    if (TAB !== 'factories') showTab(TAB);
  });
}

function closeBlackboard() { $('bb-modal').classList.remove('show'); }

let TAB = 'factories';
/** Open the Blackboard on a tab (and, for Items, an item). */
export function goBlackboard(tab, item) {
  if (item !== undefined) $('bb-items-q').value = itemName(item);
  showTab(tab);
  if (!isOpen()) openBlackboard();
}
function showTab(tab) {
  TAB = tab;
  document.querySelectorAll('#bb-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  document.querySelectorAll('#bb-box > .bb-pane').forEach(p => { p.style.display = p.id === 'bb-' + tab ? '' : 'none'; });
  if (tab === 'factories') drawRoutes();
  if (tab === 'map') renderMapTab();
  if (tab === 'items') renderItems();
}

function saveNow() {
  clearTimeout(saveTimer);
  return fetch('/api/blackboard', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(LAYOUT) });
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fetch('/api/blackboard', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(LAYOUT),
  }), 400);
}

// ══════════════════════════════════════════════════════════
// BETWEEN FACTORIES
// ══════════════════════════════════════════════════════════…

const factory = key => DATA?.factories.find(f => f.key === key);

function renderFactories() {
  const board = $('bb-board');
  board.querySelectorAll('.bb-card').forEach(c => c.remove());
  if (!DATA.factories.length) {
    board.insertAdjacentHTML('beforeend',
      '<div class="bb-card" style="left:20px;top:20px;padding:10px">No saved factories yet — save a scenario first.</div>');
    return;
  }
  // not placed yet: a grid laid out like the map — rows north to south, west to east in each
  const cols = Math.ceil(Math.sqrt(DATA.factories.length)), slot = {};
  const byY = [...DATA.factories].sort((a, b) => (a.at?.[1] ?? 0) - (b.at?.[1] ?? 0));
  for (let r = 0; r * cols < byY.length; r++)
    byY.slice(r * cols, (r + 1) * cols).sort((a, b) => (a.at?.[0] ?? 0) - (b.at?.[0] ?? 0)).forEach((f, c) => { slot[f.key] = [c, r]; });
  DATA.factories.forEach(f => {
    const [c, r] = slot[f.key];
    const pos = LAYOUT.positions[f.key] || { x: 30 + c * 420, y: 30 + r * 340 };   // room for the bands
    const card = document.createElement('div');
    card.className = 'bb-card';
    card.dataset.key = f.key;
    card.style.left = pos.x + 'px';
    card.style.top = pos.y + 'px';
    // In: where it comes from (its "From factories"). Out: how much others take.
    const from = it => (f.sources || []).filter(x => x.item === it).map(x => factory(x.factory)?.name || x.factory);
    const note = (it, r, out) => {
      if (!out) return from(it).length ? `<div class="bb-sub">from ${from(it).join(', ')}</div>` : '';
      const by = f.taken_by?.[it] || {};
      const t = Object.values(by).reduce((a, v) => a + v, 0);
      if (!t) return '';
      const over = r != null && t > r + 1e-6;
      const who = Object.entries(by).map(([k, v]) => `${fmt(v)} ${k === '@storage' ? 'stored' : `to ${factory(k)?.name || k}`}`).join(', ');
      return `<div class="bb-sub ${over ? 'bb-warn' : ''}">${who}${over ? ` — ${fmt(t - r)} more than it makes` : r != null && r - t > 1e-3 ? `; ${fmt(r - t)} left` : ''}</div>`;
    };
    const rows = (title, obj, cls = '', out = false) => {
      const e = Object.entries(obj);
      return e.length ? `<div class="bb-sec">${title}</div>` + e.map(([it, r]) => `
        <div class="bb-row ${cls}"><span class="bb-item">${itemName(it)}${FLUIDS.has(it) ? ' 💧' : ''}</span>
        <span class="bb-rate">${r == null ? 'max' : fmt(r) + '/min'}</span></div>${note(it, r, out)}`).join('') : '';
    };
    card.innerHTML = `
      <div class="bb-head-row">
        <span class="bb-name" title="Open in the solver">${f.name}</span>
        ${f.solved ? '' : '<span class="bb-tag" title="No current plan — showing the scenario\'s own numbers. Solve it for exact rates.">not solved</span>'}
        <span class="bb-route-h" title="Drag onto another factory for a path between them, or onto a path's box to add a stop">⇄</span>
      </div>
      ${rows('In', f.imports)}${rows('Out', f.exports, '', true)}${rows('Surplus', f.surplus, 'bb-dim', true)}
      ${!Object.keys({ ...f.imports, ...f.exports, ...f.surplus }).length ? '<div class="bb-sec">Self-contained</div>' : ''}`;
    card.querySelector('.bb-name').addEventListener('click', () => onOpenFactory(f.key));
    card.querySelector('.bb-route-h').addEventListener('mousedown', e => startRoute(e, f.key));
    dragCard(card, card.querySelector('.bb-head-row'));
    board.appendChild(card);
  });
  drawRoutes();
}

function dragCard(card, handle) {
  handle.addEventListener('mousedown', e => {
    if (e.target.closest('.bb-name, .bb-route-h')) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, ox = card.offsetLeft, oy = card.offsetTop;
    const move = ev => {
      card.style.left = Math.max(0, ox + ev.clientX - sx) + 'px';
      card.style.top = Math.max(0, oy + ev.clientY - sy) + 'px';
      drawRoutes();
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      LAYOUT.positions[card.dataset.key] = { x: card.offsetLeft, y: card.offsetTop };
      save();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
}

function boardXY(ev) {
  const b = $('bb-board').getBoundingClientRect();
  return [ev.clientX - b.left + $('bb-board').scrollLeft, ev.clientY - b.top + $('bb-board').scrollTop];
}

const centre = key => {
  const c = $('bb-board').querySelector(`.bb-card[data-key="${key}"]`);
  return c ? [c.offsetLeft + c.offsetWidth / 2, c.offsetTop + Math.min(c.offsetHeight / 2, 60)] : null;
};

function startRoute(e, from) {
  e.preventDefault();
  e.stopPropagation();
  const svg = $('bb-links');
  const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  tmp.setAttribute('class', 'bb-link-tmp');
  svg.appendChild(tmp);
  const [x1, y1] = centre(from);
  tmp.setAttribute('x1', x1); tmp.setAttribute('y1', y1);
  const move = ev => { const [x, y] = boardXY(ev); tmp.setAttribute('x2', x); tmp.setAttribute('y2', y); };
  move(e);
  const up = ev => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    tmp.remove();
    const hit = document.elementFromPoint(ev.clientX, ev.clientY);
    const to = hit?.closest('.bb-card')?.dataset.key, onPath = hit?.closest('.bb-link-label')?.dataset.path;
    if (onPath != null) {                       // onto a path: one more stop on it
      const rt = LAYOUT.routes[+onPath];
      if (!stopsOf(rt).includes(from)) { rt.stops = [...stopsOf(rt), from]; NET = null; save(); }
    } else if (to && to !== from && pathOn(from, to) < 0) {
      LAYOUT.routes.push({ stops: [from, to], loop: false, mode: 'train', trip_min: 4 });
      NET = null; save();
    }
    drawRoutes();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

// What a path carries: the network plan's items when it has one, else what
// its stops import from each other ("From factories") — on the first path
// that has both…
function routeFlows(rt, i) {
  const plan = NET?.routes?.[i];
  if (plan) return plan.items.map(x => ({ from: x.from, to: x.to, item: x.item, rate: x.rate }));
  const out = [], st = stopsOf(rt);
  st.forEach(dst => (factory(dst)?.sources || []).forEach(f => {
    if (f.factory !== dst && st.includes(f.factory) && f.rate > 0 && pathOn(f.factory, dst) === i)
      out.push({ from: f.factory, to: dst, item: f.item, rate: +f.rate });
  }));
  return out;
}

const SVG = 'http://www.w3.org/2000/svg';
const nameOf = k => (k === STORE ? 'Storage' : factory(k)?.name || k);
const flowTitle = f => `${nameOf(f.from)} → ${nameOf(f.to)}: ${itemName(f.item)} ${fmt(f.rate)}/min`;

// A path's stretches, stop to stop (and the last back to the first, round a
// loop), each with what rides it, either way
function stretchesOf(rt, flows) {
  const st = stopsOf(rt), n = st.length - 1;
  const segs = st.slice(1).map((b, k) => ({ a: st[k], b, legs: looped(rt) ? [k] : [k, 2 * n - 1 - k] }));
  if (looped(rt)) segs.push({ a: st[n], b: st[0], legs: [n] });
  segs.forEach(sg => {
    sg.items = flows.filter(f => hopsOf(rt, f.from, f.to).some(h => sg.legs.includes(h)))
      .sort((x, y) => y.rate - x.rate || x.item.localeCompare(y.item));
    sg.rate = sg.items.reduce((t, f) => t + f.rate, 0);
  });
  return segs;
}

function drawRoutes() {
  if (!DATA || !isOpen()) return;
  const board = $('bb-board'), svg = $('bb-links');
  svg.setAttribute('width', board.scrollWidth);
  svg.setAttribute('height', board.scrollHeight);
  svg.innerHTML = '';
  // a label's box losing focus as it goes can redraw first: take only what's still there
  board.querySelectorAll('.bb-link-label').forEach(x => { if (x.isConnected) x.remove(); });
  // A band per stretch between two stops, made of what rides it either way; one scale for every band
  const flows = LAYOUT.routes.map((rt, i) => routeFlows(rt, i));
  const stretches = LAYOUT.routes.map((rt, i) => stretchesOf(rt, flows[i]));
  const scale = bandScale(stretches.flat().map(sg => ({ total: sg.rate })), 28), placed = [];
  LAYOUT.routes.forEach((rt, i) => {
    const pts = stopsOf(rt).map(centre);
    if (pts.some(p => !p)) return;
    let half = 0;
    stretches[i].forEach((sg, k) => {
      const a = centre(sg.a), b = centre(sg.b);
      if (sg.items.length) {
        const g = document.createElementNS(SVG, 'g');
        g.setAttribute('class', 'bb-band');
        const band = bandStripes(a, b, sg.items, scale);
        if (!k) half = band.width / 2;
        band.stripes.forEach(st => {
          const line = document.createElementNS(SVG, 'line');
          line.setAttribute('x1', st.x1); line.setAttribute('y1', st.y1);
          line.setAttribute('x2', st.x2); line.setAttribute('y2', st.y2);
          line.setAttribute('stroke', colorOf(st.flow.item, FLUIDS.has(st.flow.item)));
          line.setAttribute('stroke-width', st.w);
          line.setAttribute('class', 'bb-stripe');
          line.innerHTML = `<title>${flowTitle(st.flow)}</title>`;
          g.appendChild(line);
        });
        svg.appendChild(g);
      } else {   // a stretch with nothing on it yet
        const line = document.createElementNS(SVG, 'line');
        line.setAttribute('x1', a[0]); line.setAttribute('y1', a[1]);
        line.setAttribute('x2', b[0]); line.setAttribute('y2', b[1]);
        line.setAttribute('class', 'bb-link');
        svg.appendChild(line);
      }
    });
    const items = flows[i], total = items.reduce((t, f) => t + f.rate, 0), st = stopsOf(rt);
    const lab = document.createElement('div');
    lab.className = 'bb-link-label';
    lab.dataset.path = i;
    // two stops: just below the band's middle, so the band stays in view; more: in the middle of them
    const at = st.length === 2 ? [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2 + half + 6]
      : [pts.reduce((t, p) => t + p[0], 0) / pts.length, pts.reduce((t, p) => t + p[1], 0) / pts.length];
    lab.style.left = at[0] + 'px';
    lab.style.top = at[1] + 'px';
    const plan = NET?.routes?.[i] || (items.length ? declaredLoad(rt, items) : null);
    const hv = plan && heavy(plan, items);
    lab.innerHTML = `
      ${st.length > 2 ? `<div class="bb-stops">${st.map((k, j) => `<span class="bb-stop" data-stop="${j}" title="Take ${nameOf(k)} off this path">${nameOf(k)}</span>`).join(looped(rt) ? ' → ' : ' ⇄ ')}${looped(rt) ? ' →' : ''}</div>` : ''}
      <select class="bb-mode">${Object.entries(MODES).map(([m, t]) =>
        `<option value="${m}" ${m === rt.mode ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <input class="bb-trip" type="number" min="0.1" step="0.5" value="${rt.trip_min}"
        title="One ${MODES[rt.mode].toLowerCase()}'s ${st.length > 2 ? 'whole run — every stop and back' : 'round trip'}, minutes — it holds ${HOLDS[rt.mode]}"/> min ${st.length > 2 ? 'run' : 'trip'}
      ${st.length > 2 ? `<button class="bsm bb-loop ${looped(rt) ? 'act' : ''}" title="${looped(rt) ? 'A loop: round every stop and back to the first. Click: out and back along the line instead' : 'Out and back along the line. Click: a loop, from the last stop on to the first'}">⟲</button>` : ''}
      <span class="bb-x" title="Remove this path">✕</span>
      ${items.length ? `<div class="bb-route-sum" title="${items.map(flowTitle).join('\n')}">${items.length} item${items.length > 1 ? 's' : ''} · ${fmt(total)}/min</div>` : ''}
      ${plan ? `<div class="bb-route-load ${hv ? 'heavy' : ''}" title="${(hv ? hv.long + '\n\n' : '') + vehicles(plan).long.replace(/\s+/g, ' ').replace(/"/g, '&quot;')}">${hv ? hv.short : vehicles(plan).short}</div>` : ''}`;
    const changed = () => { NET = null; TRADES = null; save(); drawRoutes(); renderPlan(); };
    lab.querySelector('.bb-mode').addEventListener('change', e => { rt.mode = e.target.value; changed(); });
    lab.querySelector('.bb-trip')?.addEventListener('change', e => {
      const v = Math.max(0.1, parseFloat(e.target.value) || 4);
      if (v === rt.trip_min) return;
      rt.trip_min = v; changed();
    });
    lab.querySelector('.bb-loop')?.addEventListener('click', () => { rt.loop = !looped(rt); changed(); });
    lab.querySelectorAll('.bb-stop').forEach(x => x.addEventListener('click', () => {
      rt.stops = st.filter((_, j) => j !== +x.dataset.stop);
      rt.loop = looped(rt);
      changed();
    }));
    lab.querySelector('.bb-x').addEventListener('click', () => { LAYOUT.routes.splice(i, 1); changed(); });
    board.appendChild(lab);
    // clear of the boxes already down: moved below any it would cover
    for (let moved = true, n = 0; moved && n < 20; n++) {
      moved = false;
      for (const q of placed) {
        const x1 = lab.offsetLeft - lab.offsetWidth / 2, y1 = lab.offsetTop;
        if (x1 < q.x + q.w && q.x < x1 + lab.offsetWidth && y1 < q.y + q.h && q.y < y1 + lab.offsetHeight) {
          lab.style.top = q.y + q.h + 4 + 'px'; moved = true;
        }
      }
    }
    placed.push({ x: lab.offsetLeft - lab.offsetWidth / 2, y: lab.offsetTop, w: lab.offsetWidth, h: lab.offsetHeight });
  });
}

// Join what's on no path: with no paths yet, every factory to its nearest (all
// of them, four or fewer); else each factory on none to its nearest.
function autoJoin() {
  const fs = DATA?.factories || [];
  const d = (a, b) => (a.at && b.at ? Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) : null);
  const on = new Set(LAYOUT.routes.flatMap(stopsOf)), fresh = !LAYOUT.routes.length, joined = new Set();
  fs.forEach(a => {
    if (!fresh && on.has(a.key)) return;
    const others = fs.filter(b => b.key !== a.key).sort((x, y) => (d(a, x) ?? 1e9) - (d(a, y) ?? 1e9));
    (fresh ? (fs.length <= 4 ? others : others.slice(0, 2)) : others.slice(0, 1)).forEach(b => {
      if (pathOn(a.key, b.key) >= 0) return;
      const m = d(a, b);
      LAYOUT.routes.push({ stops: [a.key, b.key], loop: false, mode: 'train', trip_min: m == null ? 4 : Math.max(1, Math.round((1 + 2 * m / 2000) * 2) / 2) });
      joined.add(a.key); joined.add(b.key);
    });
  });
  if (joined.size) { saveNow(); drawRoutes(); }
  return joined.size;
}

// Plan: join what's on no path, then the network plan and every trade ranked, together
function planNetwork() {
  const panel = $('bb-net');
  panel.style.display = '';
  if ((DATA?.factories || []).length < 2) { panel.innerHTML = '<p class="bb-hint">Save a second factory: the plan moves things between them.</p>'; return; }
  JOINED = autoJoin();
  NET = TRADES = null;
  panel.innerHTML = '<p class="bb-hint">Planning — every trade, tried on its own…</p>';
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  Promise.all([post('/api/network', { routes: LAYOUT.routes }),
               post('/api/trades', { routes: LAYOUT.routes, nearby_km: +$('bb-near-km').value || 0 })])
    .then(([net, tr]) => { NET = net; TRADES = tr; drawRoutes(); renderPlan(); })
    .catch(e => { panel.innerHTML = `<p class="bb-warn">Planning failed: ${e.message}</p>`; });
}

// The network plan, for the panel: what runs where, what crosses each path
function netBody() {
  if (!NET) return '';
  if (!NET.ok) return `<p class="bb-warn">${NET.error}</p>`;
  const name = k => factory(k)?.name || k;
  let h = `<p class="bb-hint">Fractional machines — a planning view. Each factory is then solved on its own for its exact build.</p>`;
  if (NET.unsolved?.length) h += `<p class="bb-warn">Not solved, so held at their declared outputs: ${NET.unsolved.join(', ')}.</p>`;
  const dres = minedLine();      // what the whole network mines, against each factory's own plan
  h += `<div class="bb-kpi"><b>${fmt(NET.throughput)}/min</b> moving between factories · <b>${fmt(NET.stacks)}</b> stacks/min</div>
    <div class="bb-hint">${dres ? `Mined, against the factories' own plans: ${dres} /min` : 'Mines what the factories\' own plans do.'}</div>
    <button class="bsm act" id="bb-apply" style="margin-top:6px" title="Write this plan into the factories, then re-solve them in order (Undo after)">Apply the network plan</button>`;
  const idle = NET.routes.filter(rt => !rt.items.length);
  NET.routes.filter(rt => rt.items.length).forEach(rt => {
    const vh = vehicles(rt), hv = heavy(rt, rt.items);
    if (hv) h += `<p class="bb-warn">${hv.long}</p>`;
    // the legs it runs loaded: the heaviest decides the vehicles, the rest ride along
    const busy = (rt.legs || []).filter(l => l.load > 1e-6);
    const top = busy.reduce((m, l) => (l.load > (m?.load ?? -1) ? l : m), null);
    h += `<div class="bb-net-s">${pathName(rt)} · ${MODES[rt.mode]}, ${rt.trip_min} min ${stopsOf(rt).length > 2 ? 'run' : 'round trip'}
      — <b>${vh.short}</b></div><div class="bb-hint">${vh.long}${busy.length > 1
        ? ` Loaded on ${busy.length} legs (${busy.map(l => `${name(l.from)} → ${name(l.to)} ${fmt(l.load)}`).join(', ')}): ${name(top.from)} → ${name(top.to)} decides; the rest ride along.` : ''}</div>`;
    h += rt.items.length ? '<table class="bb-tab"><tr><th></th><th>/min</th><th>stacks/min</th><th>' + LOAD_UNIT[rt.mode] + '</th></tr>' +
      rt.items.map(i => `<tr><td>${name(i.from)} → ${name(i.to)}: ${itemName(i.item)}</td><td>${fmt(i.rate)}</td>
        <td>${i.stacks == null ? '—' : fmt(i.stacks)}</td><td>${fmt(i.load)}</td></tr>`).join('') + '</table>'
      : '';
  });
  if (idle.length) h += `<p class="bb-hint">Nothing to carry: ${idle.map(pathName).join(' · ')}</p>`;
  NET.factories.forEach(f => {
    const r = f.recipes, list = (o, fmtv) => Object.entries(o).map(([k, v]) => `${recipeName(k)} ${fmtv(v)}`).join(', ');
    const lines = [];
    if (Object.keys(r.added).length) lines.push(`<b>Now runs</b> ${list(r.added, v => `(${fmt(v)})`)}`);
    if (Object.keys(r.dropped).length) lines.push(`<b>No longer runs</b> ${list(r.dropped, () => '')}`);
    if (Object.keys(r.changed).length) lines.push(`<b>Changes</b> ${list(r.changed, v => `${fmt(v[0])} → ${fmt(v[1])}`)}`);
    const res = Object.entries(f.resources).filter(([, x]) => x.used > 0.01 || x.before > 0.01).map(([it, x]) => {
      const d = x.used - x.before;
      return `${itemName(it)} ${fmt(x.used)} of ${fmt(x.supply)}${Math.abs(d) > 0.01 ? ` <span class="${d < 0 ? 'bb-ok' : 'bb-warn'}">(${d < 0 ? '' : '+'}${fmt(d)})</span>` : ''}`;
    });
    const hr = NET.headroom?.[f.key];
    h += `<div class="bb-net-s">${f.name}</div>
      <div class="bb-net-b">${lines.join('<br>') || 'Same recipes as its own plan.'}</div>
      ${res.length ? `<div class="bb-net-b">Draws: ${res.join(' · ')}</div>` : ''}
      ${hr ? `<div class="bb-net-b">With the network's leftovers: up to <b>${fmt(hr.most)}</b>
        ${hr.unit === 'per_min' ? `${itemName(hr.items[0])}/min` : `goal score (${hr.items.map(itemName).join(' + ')})`}
        — now ${fmt(hr.now)}</div>` : ''}`;
  });
  return h;
}
// What the network mines against the factories' own plans, in a line
function minedLine() {
  const tot = {};
  (NET?.factories || []).forEach(f => Object.entries(f.resources).forEach(([it, x]) => { tot[it] = (tot[it] || 0) + x.used - x.before; }));
  return Object.entries(tot).filter(([, d]) => Math.abs(d) > 0.5).sort((a, b) => a[1] - b[1])
    .map(([it, d]) => `<span class="${d < 0 ? 'bb-ok' : 'bb-warn'}">${itemName(it)} ${d < 0 ? '' : '+'}${fmt(Math.round(d))}</span>`).join(' · ');
}

// ── Plan: the one panel ──
// What to change, ranked (Compare trades), and the network plan underneath —
// each with Apply, and Undo after…
let JOINED = 0;
function renderPlan() {
  const panel = $('bb-net');
  if (!NET && !TRADES) { panel.style.display = 'none'; return; }
  panel.style.display = '';
  const m = minedLine();
  panel.innerHTML = `<div class="bb-net-t">Plan <span class="bb-x" id="bb-net-close" title="Close">✕</span></div>
    ${JOINED ? `<p class="bb-hint">Joined ${JOINED} factor${JOINED > 1 ? 'ies' : 'y'} on no path to the nearest, by train — change the vehicle and trip on its box.</p>` : ''}
    <div id="bb-chain"></div>
    ${tradesBody()}
    ${NET ? `<details class="bb-plan-net"${TRADES?.ok ? '' : ' open'}><summary><b>The network plan</b> — the same goals, least ore and transport${m ? `: ${m}` : ''}</summary>${netBody()}</details>` : ''}`;
  $('bb-net-close').addEventListener('click', () => { panel.style.display = 'none'; });
  $('bb-apply')?.addEventListener('click', applyNet);
  wireTrades(panel);
}

// ══════════════════════════════════════════════════════════
// ITEMS — every item across the factories: made, taken, stored, free
// ══════════════════════════════════════════════════════════…

function renderItems() {
  if (!DATA) return;
  const all = new Set();
  DATA.factories.forEach(f => [f.exports, f.surplus, f.inside, f.imports, f.storage].forEach(o => Object.keys(o || {}).forEach(it => all.add(it))));
  $('bb-items-list').innerHTML = [...all].sort().map(it => `<option value="${itemName(it)}">`).join('');
  const out = $('bb-items-out');
  const want = $('bb-items-q').value.trim().toLowerCase().replace(/_/g, ' ');
  // nothing typed: what moves — stored or taken by another factory, most first
  const moved = it => DATA.factories.reduce((s, f) => s + Object.values(f.taken_by?.[it] || {}).reduce((a, r) => a + r, 0), 0);
  const exact = want ? [...all].filter(it => itemName(it).toLowerCase() === want) : [];
  const items = !want ? [...all].filter(it => moved(it) > 1e-6).sort((a, b) => moved(b) - moved(a))
    : exact.length ? exact : [...all].filter(it => itemName(it).toLowerCase().includes(want)).sort().slice(0, 12);
  if (!items.length) {
    out.innerHTML = `<p class="bb-hint">${want ? 'No factory makes or takes that.' : 'Nothing stored or moved between factories yet — type an item to see who makes it.'}</p>`;
    return;
  }
  const unit = it => (FLUIDS.has(it) ? ' m³' : '') + '/min';
  const nm = k => `<span class="bb-name" data-key="${k}" style="font-weight:400">${factory(k)?.name || k}</span>`;
  out.innerHTML = items.map(it => {
    const makers = DATA.factories.map(f => {
      const made = it in (f.exports || {}) ? f.exports[it] : f.surplus?.[it];   // null: a goal not solved yet
      const by = f.taken_by?.[it] || {};
      const stored = by[STORE] || 0;
      const others = Object.entries(by).filter(([k]) => k !== STORE && k !== f.key);
      const taken = others.reduce((s, [, r]) => s + r, 0);
      return { f, made, stored, others, left: made == null ? null : made - taken - stored, inside: f.inside?.[it] || 0 };
    }).filter(m => m.made !== undefined || m.inside > 0 || m.stored > 0)
      .sort((a, b) => (b.left ?? -1) - (a.left ?? -1) || (b.made || 0) - (a.made || 0));
    const takers = DATA.factories.filter(f => (f.sources || []).some(s => s.item === it && !factory(s.factory)));
    const free = makers.reduce((s, m) => s + Math.max(0, m.left || 0), 0);
    const stored = makers.reduce((s, m) => s + m.stored, 0);
    const rows = makers.map(m => {
      const sends = m.made !== undefined;
      return `<tr><td>${nm(m.f.key)}${m.f.solved ? '' : ' <span class="bb-hint">(not solved)</span>'}</td>
        <td class="num">${sends ? (m.made == null ? 'max' : fmt(m.made)) : '—'}</td>
        <td class="st-by">${m.others.length ? m.others.map(([k, r]) => `${nm(k)} ${fmt(r)}`).join(' · ') : ''}</td>
        <td class="num"><input class="st-in" data-sto="${m.f.key}" data-item="${it}" inputmode="decimal" value="${m.stored ? fmt(m.stored).replace(/,/g, '') : ''}" placeholder="0"
          title="Sent to storage by ${m.f.name} — change it here; that factory is saved with it"/></td>
        <td class="num ${m.left != null && m.left < -1e-6 ? 'bb-warn' : m.left > 1e-6 ? 'bb-ok' : ''}">${m.left == null ? '—' : fmt(m.left)}</td>
        <td class="bb-hint">${m.inside > 0 && !sends ? `makes ${fmt(m.inside)} inside and uses it all` : m.inside > (m.made || 0) + 1e-6 ? `${fmt(m.inside)} made, ${fmt(m.inside - (m.made || 0))} used inside` : ''}</td></tr>`;
    }).join('');
    return `<div class="fd-item"><h4>${itemName(it)}${FLUIDS.has(it) ? ' 💧' : ''} <span class="bb-hint" style="font-weight:400">· ${fmt(free)}${unit(it)} free${stored ? ` · ${fmt(stored)} stored` : ''}</span></h4>
      ${makers.length ? `<table class="st-tab"><tr><th>Factory</th><th style="text-align:right">Sends out</th><th>Taken by</th>
        <th style="text-align:right">Stored</th><th style="text-align:right">Free</th><th></th></tr>${rows}</table>` : '<p class="bb-hint">No saved factory makes it.</p>'}
      ${takers.length ? `<p class="bb-hint">Also brought in from outside the planner by ${takers.map(f => nm(f.key)).join(', ')}.</p>` : ''}</div>`;
  }).join('') + '<p class="bb-hint">Importing more than a factory has free takes the rest out of its storage. Stored items are held out of every import.</p>';
  out.querySelectorAll('.bb-name[data-key]').forEach(t => t.addEventListener('click', () => onOpenFactory(t.dataset.key)));
  out.querySelectorAll('[data-sto]').forEach(inp => {
    const set = () => {
      const v = Math.max(0, parseFloat(inp.value) || 0);
      setStored(inp.dataset.sto, inp.dataset.item, v).then(d => {
        if (d.error) { inp.classList.add('bb-warn'); inp.title = d.error; return; }
        document.dispatchEvent(new CustomEvent('factory-edited', { detail: { key: inp.dataset.sto, item: inp.dataset.item, storage: d.rate } }));
        openBlackboard();
      });
    };
    inp.addEventListener('change', set);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
  });
}

// ══════════════════════════════════════════════════════════
// POWER — what each factory draws and makes, and the grid
// ══════════════════════════════════════════════════════════…

// The grid, at the top of the map's side panel: what's made and used, spare
// or short (and with every geyser at its low), each factory's net — hover a
// factory for its machines, extractors, generators and cap…
function renderPower(el) {
  if (!DATA || !el) return;
  let made = 0, used = 0, geoFactories = 0;
  const rows = DATA.factories.map(f => {
    const p = f.power || {};
    const draw = (p.machines || 0) + (p.extractors || 0), make = (p.generators || 0) + (p.geothermal || 0);
    used += draw; made += make; geoFactories += p.geothermal || 0;
    const net = (p.machines || 0) - (p.generators || 0);
    const capped = p.cap != null && p.solved && net >= 0.99 * (p.cap + (p.geothermal || 0)) - 1e-6;
    const tip = [`Machines ${p.solved ? fmt(p.machines || 0) : '— (not solved)'} MW`, `Extractors ${fmt(p.extractors || 0)} MW`,
      `Generators ${p.solved ? fmt(p.generators || 0) : '—'} MW`, ...(p.geothermal ? [`Geothermal ${fmt(p.geothermal)} MW`] : []),
      `Cap ${p.cap == null ? 'none' : fmt(p.cap) + ' MW'}`, ...(capped ? ['Its plan uses all its cap: more power would let it make more'] : [])].join('\n');
    if (!draw && !make) return '';
    return `<div class="mp-lg" title="${tip}"><span class="bb-name" data-key="${f.key}" style="font-weight:400">${f.name}</span>${capped ? ' <span class="bb-warn">cap</span>' : ''}
      <b class="${make - draw < -1e-6 ? 'bb-warn' : 'bb-ok'}">${make - draw >= 0 ? '+' : ''}${fmt(Math.round(make - draw))}</b></div>`;
  }).join('');
  const geo = (LAYOUT.geysers || []).map(mapNode).filter(Boolean).reduce((a, n) => a + (GEO_MW[n.p] || 0), 0);
  made += geo;
  const bal = made - used, low = bal - (geo + geoFactories) / 2;
  el.innerHTML = `<div class="n-sent-t">Power grid</div>
    <div class="bb-kpi">${fmt(Math.round(made))} MW made · ${fmt(Math.round(used))} used ·
      <span class="${bal < 0 ? 'bb-warn' : 'bb-ok'}"><b>${bal >= 0 ? fmt(Math.round(bal)) + ' spare' : fmt(Math.round(-bal)) + ' short'}</b></span></div>
    ${geo + geoFactories ? `<div class="n-hint">Every geyser at its low: <span class="${low < 0 ? 'bb-warn' : 'bb-ok'}">${low >= 0 ? fmt(Math.round(low)) + ' MW spare' : fmt(Math.round(-low)) + ' MW short'}</span></div>` : ''}
    <div class="pw-rows">${rows}${geo ? `<div class="mp-lg">⚡ Geothermal on the grid<b class="bb-ok">+${fmt(geo)}</b></div>` : ''}</div>`;
  el.querySelectorAll('.bb-name[data-key]').forEach(t => t.addEventListener('click', () => onOpenFactory(t.dataset.key)));
}

// ══════════════════════════════════════════════════════════
// MAP — every factory's nodes, what your save mines, what's free
// ══════════════════════════════════════════════════════════…

function renderMapTab() {
  const el = $('bb-map');
  el.innerHTML = '<p class="bb-hint" style="padding:14px">Loading the map…</p>';
  fetchFactoryOutputs().then(o => mountMapView(el, {
    owners: o.nodes || {}, factories: o.factories.map(f => ({ key: f.key, name: f.name })),
    pins: o.pins || [], onOpen: onOpenFactory,
    // what each factory's nodes give that its plan doesn't use, less what others already take of it
    spare: o.factories.flatMap(f => Object.entries(f.spare || {}).map(([item, v]) => {
      const taken = Object.entries(o.claims[f.key]?.[item] || {}).reduce((a, [k, r]) => a + (k === f.key ? 0 : r), 0);
      return { factory: f.key, name: f.name, item, left: Math.max(0, Math.min(v, f.made[item] ?? v) - taken), stale: f.stale,
               ids: Object.entries(o.nodes || {}).filter(([, k]) => k === f.key).map(([id]) => id) };
    })),
    // the grid's geothermal generators: saved with the board, at once
    grid: LAYOUT.geysers || [],
    network: mapNetwork(),
    onGrid: ids => { LAYOUT.geysers = ids; saveNow(); },
    onPower: renderPower,
  }));
}

// The network for the map: factories where their nodes are, and each path —
// its stretches, what rides each (the network plan's, else what the
// factories' imports declare) and the vehicles it keeps busy…
const ICON = { train: '🚆', truck: '🚚', tractor: '🚜', drone: '🛸' };
function mapNetwork() {
  if (!DATA) return null;
  const hubs = DATA.factories.filter(f => f.at).map(f => ({ key: f.key, name: f.name, x: f.at[0], y: f.at[1] }));
  if (!hubs.length) return null;
  const paths = LAYOUT.routes.map((rt, i) => {
    const fl = routeFlows(rt, i), plan = NET?.ok ? NET.routes[i] : fl.length ? declaredLoad(rt, fl) : null;
    return { mode: rt.mode, icon: ICON[rt.mode], name: pathName(rt), what: MODES[rt.mode],
      run: `${rt.trip_min} min ${stopsOf(rt).length > 2 ? (looped(rt) ? 'loop' : 'run') : 'round trip'}`,
      vehicles: plan ? vehicles(plan).short : '',
      // each load on a stretch, and the stops it passes on the way (it rides on through them)
      segs: stretchesOf(rt, fl).map(sg => ({ a: sg.a, b: sg.b, an: nameOf(sg.a), bn: nameOf(sg.b), rate: sg.rate,
        lines: sg.items.map(f => { const via = hopsOf(rt, f.from, f.to).slice(0, -1).map(h => nameOf(legsOf(rt)[h][1]));
          return flowTitle(f) + (via.length ? ` <span>· via ${via.join(', ')}</span>` : ''); }) })) };
  });
  return { hubs, paths };
}

// Write the plan into the factories: what each takes from the others becomes
// its imports, the alternates it now runs are switched on; then re-solve them
// in order, so each gets its exact build.
function applyNet() {
  const flows = NET.routes.flatMap(rt => rt.items.map(i => ({ from: i.from, to: i.to, item: i.item, rate: i.rate })));
  const alts = {};
  NET.factories.forEach(f => {
    const a = Object.keys(f.recipes.added).filter(k => RECIPES[k]?.alternate);
    if (a.length) alts[f.key] = a;
  });
  applyFlows(flows, alts);
}
// Write what crosses into the factories' imports (and switch on alternates), then re-solve them in order
// (at once — Undo puts each factory back as it was)
function applyFlows(flows, alts = {}) {
  const name = k => factory(k)?.name || k;
  if (!flows.length && !Object.keys(alts).length) { $('bb-chain').innerHTML = '<p class="bb-hint">Nothing to change.</p>'; return; }
  fetch('/api/apply-network', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ flows, alts }) })
    .then(r => r.json()).then(d => {
      if (d.error) { $('bb-chain').innerHTML = `<p class="bb-warn">${d.error}</p>`; return; }
      UNDO_APPLY = d.before || {};
      const said = `<div class="bb-applied">Applied to ${(d.changed || []).map(name).join(', ') || 'nothing — already so'}
        ${Object.keys(UNDO_APPLY).length ? '<button class="bsm" id="bb-undo" title="Put each factory back as it was, and re-solve them">↶ Undo</button>' : ''}</div>`;
      const wireUndo = () => $('bb-undo')?.addEventListener('click', undoApply);
      $('bb-chain').innerHTML = said; wireUndo();
      document.dispatchEvent(new CustomEvent('factories-changed', { detail: { keys: d.changed || [] } }));
      if (!(d.changed || []).length) return;
      document.dispatchEvent(new CustomEvent('resolve-chain-watch'));
      const off = onChain(st => {
        const el = $('bb-chain');
        if (!el) { off(); return; }
        if (st.run < d.run) return;     // an earlier one
        el.innerHTML = said + chainHTML(st); wireUndo();
        if (!st.running) { off(); openBlackboard(); }
      });
    });
}
// Undo an Apply: each factory back to the version kept just before, then re-solved
let UNDO_APPLY = {};
function undoApply() {
  const keys = Object.keys(UNDO_APPLY);
  Promise.all(keys.map(k => fetch(`/api/history/${k}/${UNDO_APPLY[k]}/restore`, { method: 'POST' })))
    .then(() => {
      UNDO_APPLY = {};
      $('bb-chain').innerHTML = `<p class="bb-hint">Put back: ${keys.map(k => factory(k)?.name || k).join(', ')}.</p>`;
      document.dispatchEvent(new CustomEvent('factories-changed', { detail: { keys } }));
      document.dispatchEvent(new CustomEvent('resolve-chain', { detail: { keys } }));
      openBlackboard();
    });
}


// ══════════════════════════════════════════════════════════
// COMPARING TRADES
// ══════════════════════════════════════════════════════════…
let TRADES = null;
function tradesBody() {
  const d = TRADES;
  if (!d) return '';
  if (!d.ok) return `<p class="bb-warn">${d.error || 'Nothing to compare.'}</p>`;
  const nm = k => d.names?.[k] || k;
  const pc = v => `${v > 0 ? '+' : ''}${Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(1)}%`;
  const gains = t => Object.entries(t.gain || {}).flatMap(([k, gs]) => Object.entries(gs).map(([it, p]) =>
    t.new?.[k]?.[it] != null ? `<span class="tr-g">${fmt(t.new[k][it])}/min</span> ${itemName(it)} <span class="n-hint">at ${nm(k)}, from none</span>`
      : `<span class="tr-g">${pc(p)}</span> ${itemName(it)} <span class="n-hint">at ${nm(k)}</span>`)).join(' · ');
  const freed = t => Object.entries(t.freed || {}).flatMap(([k, fr]) => Object.entries(fr).map(([it, v]) =>
    `${fmt(v)}/min ${itemName(it)} <span class="n-hint">at ${nm(k)}</span>`)).join(' · ');
  const moves = t => (t.routes || []).map(r => vehicles({ ...r, cars: r.cars }).short).join(' · ');
  // what it takes from free nodes nearby, per factory, biggest first (the node counts on hover)
  const near = t => Object.entries(t.nearby || {}).map(([k, res]) => `<div class="bb-net-b"><b>Near ${nm(k)}</b>: ${
    Object.entries(res).sort((a, b) => b[1] - a[1]).map(([it, v]) => {
      const n = (d.nearby_nodes?.[k]?.[it] || []).length;
      return `<span title="of ${n} free node${n === 1 ? '' : 's'} nearby">${itemName(it)} ${fmt(Math.round(v))}</span>`;
    }).join(' · ')}</div>`).join('');
  // the shipments, largest first: a few, then how many more
  const shipments = (fl, most = 5) => {
    const f = [...(fl || [])].sort((a, b) => b.rate - a.rate);
    return f.slice(0, most).map(x => `${itemName(x.item)} ${fmt(Math.round(x.rate))}/min ${nm(x.from)} → ${nm(x.to)}`).join(' · ')
      + (f.length > most ? ` <span class="n-hint">+${f.length - most} smaller</span>` : '');
  };
  const row = (t, i) => `<div class="tr-row">
      <div class="tr-h"><span>${i + 1}. ${itemName(t.item)}: ${nm(t.from)} → ${nm(t.to)}</span>
        <button class="bsm" data-tr="${i}" title="Write this into the factories' imports, then re-solve them">Apply</button></div>
      ${t.score > 0.05 ? `<div>${gains(t)}</div>` : ''}
      ${t.frees > 0.25 ? `<div><span class="tr-f">frees ${t.frees.toFixed(1)}%</span>${freed(t) ? `: ${freed(t)}` : ''} <span class="n-hint">goals held</span></div>` : ''}
      <div class="n-hint">${(t.flows || []).filter(f => f.item === t.item).map(f => `${fmt(f.rate)}/min`).join(', ')}${moves(t) ? ` · ${moves(t)}` : ''}</div>
    </div>`;
  const all = d.all, nowNear = near(d.now);
  // today's trades at the rates the network would run them — against the saved plans
  const vsSaved = Object.entries(d.now.goals || {}).flatMap(([k, gs]) => Object.entries(gs)
    .filter(([, g]) => g.then - g.now > Math.max(0.01, 0.01 * g.now))
    .map(([it, g]) => `<span class="tr-g">${g.now > 1e-6 ? pc(100 * (g.then - g.now) / g.now) : `${fmt(g.then)}/min`}</span> ${itemName(it)} <span class="n-hint">at ${nm(k)}, ${fmt(g.now)} → ${fmt(g.then)}/min</span>`)).join(' · ');
  const declared = (d.now.flows || []).filter(f => f.rate > 0.05);
  return `<p class="bb-hint">What to change, best first: each trade on its own, on top of today's trades at the right rates — no goal goes down for it.
      ${d.tried} tried${d.unsolved?.length ? `; not solved, so held at their declared outputs: ${d.unsolved.join(', ')}` : ''}.</p>
    ${nowNear ? `<div class="bb-hint" style="margin-top:4px">From free nodes nearby, as things are — mined in every option below:</div>${nowNear}` : ''}
    ${vsSaved ? `<div class="tr-row"><div class="tr-h"><span>Your trades now, at the right rates</span><button class="bsm act" id="tr-now" title="Write these rates into the factories' imports, then re-solve">Apply</button></div>
      <div>${vsSaved}</div><div class="n-hint">${shipments(declared)}</div></div>` : ''}
    <div class="tr-row"><div class="tr-h"><span>All of them together</span><button class="bsm act" id="tr-all" title="The network plan: write it in, then re-solve">Apply</button></div>
      ${all.score > 0.05 ? `<div>${gains(all)}</div>` : ''}${all.frees > 0.25 ? `<div><span class="tr-f">frees ${all.frees.toFixed(1)}%</span>${freed(all) ? `: ${freed(all)}` : ''}</div>` : ''}
      <div class="n-hint">${shipments(all.flows) || 'nothing more to send'}</div></div>
    ${d.trades.length ? d.trades.map(row).join('') : '<p class="bb-hint">No single trade adds to a goal or frees anything.</p>'}
    ${d.no_effect?.length ? `<details class="bb-hint" style="margin-top:8px"><summary>${d.no_effect.length} change nothing</summary>
      ${d.no_effect.map(([a, b, it]) => `${itemName(it)} ${nm(a)} → ${nm(b)}`).join(' · ')}</details>` : ''}`;
}
function wireTrades(panel) {
  const d = TRADES;
  if (!d?.ok) return;
  $('tr-all')?.addEventListener('click', () => applyFlows(d.all.flows || []));
  $('tr-now')?.addEventListener('click', () => applyFlows((d.now.flows || []).filter(f => f.rate > 0.05)));
  panel.querySelectorAll('[data-tr]').forEach(b => b.addEventListener('click', () => applyFlows(d.trades[+b.dataset.tr].flows || [])));
}
