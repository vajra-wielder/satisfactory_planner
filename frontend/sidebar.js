/**
 * sidebar.js — the left panel, what goes in: section collapse, autocomplete,
 * fillUI/readUI; the goal and constraint editors (kv); and the supply —
 * resources, imports, storage, sent out.
 *
 * fillUI  — SC → DOM  (call when loading a scenario or resetting)
 * readUI  — DOM → SC  (call before dispatching a solve or save)
 *
 * Both go through setScenario() for scalar fields so SC mutations
 * always have a single, traceable update path.
 */
import { SC, ALL_ITEMS, itemName, setScenario, PROGRESS, RESULT, keyOf, EXTRACTORS, PURITY, MINER_TIERS, MAX_SHARDS, fetchFactoryOutputs, mapNode, loadMap } from './state.js';
import { renderMachines, updMachBadge } from './unlocks.js';
export { setUnlockedSaver, setUnlockedAlts, renderMachines, updMachBadge } from './unlocks.js';

// the map picker's code (in blackboard.js) loads the first time it opens
const openMapPicker = opts => import('./blackboard.js').then(m => m.openMapPicker(opts));

// ══════════════════════════════════════════════════════════
// SECTION COLLAPSE
// ══════════════════════════════════════════════════════════
export function toggleSec(id) {
  const sec  = document.getElementById('sec-' + id);
  const body = sec.querySelector('.secb');
  const chev = sec.querySelector('.chev');
  const hide = body.style.display === 'none';
  body.style.display = hide ? '' : 'none';
  chev.textContent   = hide ? '▼' : '▶';
}

// ══════════════════════════════════════════════════════════
// AUTOCOMPLETE  (shared helper — the goal editors and the supply use it too)
// ══════════════════════════════════════════════════════════
// opts.commit: typed text that names an item commits when you leave the box
// (not only a pick from the list); text that names none stays, marked, for you
// to fix, and opts.onType(text) keeps it across a redraw.
export function makeAC(input, onPick, dropParent, source = null, opts = {}) {
  let drop = null, cursor = -1;
  let _lastQ = null, _lastSuggestions = null;

  function suggestions(q) {
    if (!source && q === _lastQ) return _lastSuggestions;
    _lastQ = q;
    const pool = source ? source() : ALL_ITEMS;
    if (!q) return (_lastSuggestions = pool.slice(0, source ? 30 : 10));
    const ql = q.toLowerCase().replace(/\s+/g, '_').replace(/-/g, '_');
    const qd = q.toLowerCase();
    _lastSuggestions = pool
      .map(key => {
        const kl = key.toLowerCase(), dl = itemName(key).toLowerCase();
        let score = 0;
        if (kl.startsWith(ql) || dl.startsWith(qd))  score = 3;
        else if (kl.includes(ql) || dl.includes(qd))  score = 2;
        else if (dl.includes(qd.replace(/_/g, ' ')))  score = 1;
        return { key, score };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 14)
      .map(x => x.key);
    return _lastSuggestions;
  }

  function openDrop() {
    const s = suggestions(input.value);
    if (!s.length) { closeDrop(); return; }

    if (drop) {
      const existing = drop.querySelectorAll('.aci');
      const same = existing.length === s.length &&
        [...existing].every((el, i) => el.dataset.key === s[i]);
      if (same) return;
      s.forEach((key, i) => {
        if (i < existing.length) {
          if (existing[i].dataset.key !== key) {
            existing[i].textContent = itemName(key);
            existing[i].dataset.key = key;
          }
        } else {
          const d = document.createElement('div');
          d.className = 'aci';
          d.textContent = itemName(key);
          d.dataset.key = key;
          d.addEventListener('mousedown', ev => { ev.preventDefault(); pick(key); });
          drop.appendChild(d);
        }
      });
      for (let i = existing.length - 1; i >= s.length; i--) existing[i].remove();
      return;
    }

    drop = document.createElement('div');
    drop.className = 'acd';
    s.forEach(key => {
      const d = document.createElement('div');
      d.className = 'aci';
      d.textContent = itemName(key);
      d.dataset.key = key;
      d.addEventListener('mousedown', ev => { ev.preventDefault(); pick(key); });
      drop.appendChild(d);
    });
    (dropParent || input.parentNode).appendChild(drop);
  }

  function closeDrop() {
    if (drop) { drop.remove(); drop = null; }
    cursor = -1;
  }

  function pick(key) {
    input.value = itemName(key);
    onPick(key);
    closeDrop();
  }

  // The item typed text names: its name or key exactly, in the list first, then any item
  function named(text) {
    const t = text.trim().toLowerCase();
    if (!t) return null;
    const is = k => itemName(k).toLowerCase() === t || k.toLowerCase() === t.replace(/\s+/g, '_');
    return (source ? source() : []).find(is) || ALL_ITEMS.find(is) || null;
  }
  const mark = () => {
    const bad = !!input.value.trim() && !named(input.value);
    input.classList.toggle('ac-bad', bad);
    input.title = bad ? 'Not an item — pick one from the list' : '';
  };
  if (opts.commit) {
    input.addEventListener('change', () => {
      opts.onType?.(input.value);
      const key = named(input.value);
      if (key && (itemName(key) !== input.value || opts.current?.() !== key)) {
        input.value = itemName(key);
        (opts.onCommit || onPick)(key);   // in place, so the click that left the box still lands
      }
      mark();
    });
    input.addEventListener('input', () => { opts.onType?.(input.value); input.classList.remove('ac-bad'); });
    mark();
  }

  let _inputTimer = null;
  input.addEventListener('focus', openDrop);
  input.addEventListener('input', () => {
    clearTimeout(_inputTimer);
    _inputTimer = setTimeout(() => { closeDrop(); openDrop(); }, 120);
  });
  input.addEventListener('blur',  () => setTimeout(closeDrop, 160));
  input.addEventListener('keydown', e => {
    if (!drop) {
      if (e.key === 'Enter' && input.value.trim()) {
        const top = suggestions(input.value)[0];
        if (top) { e.preventDefault(); pick(top); }
      }
      return;
    }
    const its = drop.querySelectorAll('.aci');
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      cursor = Math.min(cursor + 1, its.length - 1);
      its.forEach((el, i) => el.classList.toggle('active', i === cursor));
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      cursor = Math.max(cursor - 1, 0);
      its.forEach((el, i) => el.classList.toggle('active', i === cursor));
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const key = cursor >= 0 ? its[cursor].dataset.key : its[0]?.dataset.key;
      if (key) pick(key);
    }
    if (e.key === 'Escape') closeDrop();
  });

  return { closeDrop };
}

// ══════════════════════════════════════════════════════════
// FILL / READ UI
//
// fillUI  — SC → DOM.  Single source of truth for populating
//           the form from the current scenario object.
//
// readUI  — DOM → SC.  Reads scalar inputs and calls syncAllKv
//           so every panel's KV state is flushed before a solve
//           or save.  All scalar writes go through setScenario()
//           so mutations are traceable and never silently partial.
// ══════════════════════════════════════════════════════════

export function fillUI({ skipMachines = false } = {}) {
  // Scalar fields — DOM ← SC
  document.getElementById('sc-name').value = SC.name        || '';
  document.getElementById('sc-desc').value = SC.description || '';
  document.getElementById('sc-sh').value   = SC.power_shards_available ?? '';
  document.getElementById('sc-sl').value   = SC.somersloops_available  ?? '';
  document.getElementById('sc-mp').value   = SC.max_power_mw           ?? '';
  document.getElementById('sc-mm').value   = SC.max_machines           ?? '';
  document.getElementById('sc-nt').value   = SC.notes || '';

  // Min New Alts toggle
  const mnaBtn = document.getElementById('ssc-min-new-alts');
  if (mnaBtn) mnaBtn.classList.toggle('on', !!SC.minimize_new_alts);
  document.getElementById('ssc-machines-first')?.classList.toggle('on', !!SC.machines_first);
  document.querySelectorAll('#sl-mode button').forEach(b =>
    b.classList.toggle('on', b.dataset.mode === (SC.sloop_search || 'dive')));

  // KV panels
  loadAllKv();
  loadSupply();

  // Unlocks — skipped at boot; drawn when the window first opens
  if (!skipMachines) { renderMachines(); updMachBadge(); }
}

export function readUI() {
  // All scalar fields go through setScenario so updates are centralised.
  const mnaBtn = document.getElementById('ssc-min-new-alts');
  setScenario({
    name:                   document.getElementById('sc-name').value || 'New Factory',
    description:            document.getElementById('sc-desc').value || '',
    power_shards_available: _pn(document.getElementById('sc-sh').value),
    somersloops_available:  _pn(document.getElementById('sc-sl').value),
    max_power_mw:           _pn(document.getElementById('sc-mp').value),
    max_machines:           _pn(document.getElementById('sc-mm').value),
    notes:                  document.getElementById('sc-nt').value || '',
    minimize_new_alts:      mnaBtn ? mnaBtn.classList.contains('on') : false,
    machines_first:         !!document.getElementById('ssc-machines-first')?.classList.contains('on'),
    sloop_search:           document.querySelector('#sl-mode button.on')?.dataset.mode || 'dive',
  });

  SC.enabled_machines = [...(PROGRESS.machines || [])];   // shared, for every factory

  // Flush all KV panels into SC (each panel writes its own SC field)
  syncAllKv();
  syncSupply();
}

// Treat empty / null as null, otherwise parse float
function _pn(v) {
  return (v === '' || v == null) ? null : parseFloat(v) || 0;
}


// ══════════════════════════════════════════════════════════
// GOALS AND CONSTRAINTS
// ══════════════════════════════════════════════════════════
/**
 * Goals and constraints: key/value editor rows (resources are the supply, below).
 *
 * Owns:
 *   - KVS registry (one entry per named panel)
 *   - renderKv / addKv / syncKv / loadAllKv
 *
 * Callers:
 *   - sidebar.js calls loadAllKv() inside fillUI()
 *   - sidebar.js calls syncKv per panel inside readUI()
 *   - main.js calls addKv(name) on add-row button clicks
 */
// ── Expression evaluator ──────────────────────────────────
// Safely evaluates a PEMDAS arithmetic expression string.
// Allows digits, spaces, and operators +-*/()%.
// Returns the numeric result, or null if invalid/unsafe.
export function evalExpr(raw) {
  const s = raw.trim();
  if (!s) return null;
  // Whitelist: only digits, spaces, and arithmetic characters
  if (!/^[\d\s+\-*/().%]+$/.test(s)) return null;
  try {
    // Use Function instead of eval to avoid scope leakage
    // eslint-disable-next-line no-new-func
    const result = Function('"use strict"; return (' + s + ')')();
    if (typeof result !== 'number' || !isFinite(result)) return null;
    return result;
  } catch {
    return null;
  }
}

// ── Registry ──────────────────────────────────────────────
// Each panel maps to a SC field and maintains its own row list.
export const KVS = {
  obj:  { field: 'objective',           rows: [] },
  must: { field: 'must_produce',        rows: [] },
  min:  { field: 'min_produce',         rows: [] },
  max:  { field: 'max_produce',         rows: [] },
};

// ── Sync ──────────────────────────────────────────────────
// Write the current row state for one panel back into SC.
// Called on every keystroke/change so SC is always up to date.
export function syncKv(name) {
  const st = KVS[name];
  SC[st.field] = {};
  st.rows.forEach(({ key, val }) => {
    if (!key) return;
    const evaled = evalExpr(String(val));
    SC[st.field][key] = evaled !== null ? evaled : (parseFloat(val) || 0);
  });
}

// Sync all panels at once — used by readUI() before a solve.
export function syncAllKv() {
  Object.keys(KVS).forEach(syncKv);
}

// ── Load ──────────────────────────────────────────────────
// Populate rows from the current SC field, then re-render.
function loadKvFromScenario(name) {
  const st = KVS[name];
  st.rows = Object.entries(SC[st.field] || {}).map(([key, val]) => ({ key, val: String(val) }));
  renderKv(name);
}

// Load all panels — called by fillUI() when the active scenario changes.
export function loadAllKv() {
  Object.keys(KVS).forEach(loadKvFromScenario);
}

// ── Render ────────────────────────────────────────────────
// One goal list: each row says what kind of goal it is — the most of it
// (weighted), exactly, at least, at most, or into storage. Switching a row's
// kind moves it, item and amount kept.
export const KINDS = [['obj', 'max', 'The most of it — the weight sets its priority against the others'],
  ['must', '=', 'Exactly this much a minute'], ['min', '≥', 'At least this much a minute'],
  ['max', '≤', 'At most this much a minute'], ['sto', 'store', 'Into storage (a Dimensional Depot or a stockpile), out of what it makes — it makes at least this']];
export function kindSelect(kind, onChange) {
  const sel = document.createElement('select');
  sel.className = 'kv-kind';
  sel.title = 'What kind of goal';
  sel.innerHTML = KINDS.map(([k, t, tip]) => `<option value="${k}" title="${tip}" ${k === kind ? 'selected' : ''}>${t}</option>`).join('');
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}
/** A goal row (or a storage row) becomes another kind. */
export function moveGoal(from, row, to) {
  const key = from === 'sto' ? row.item : row.key, val = from === 'sto' ? row.rate : row.val;
  if (from === 'sto') { STO.splice(STO.indexOf(row), 1); syncSupply(); renderStorage(); }
  else { KVS[from].rows.splice(KVS[from].rows.indexOf(row), 1); syncKv(from); renderKv(from); }
  if (to === 'sto') { STO.push({ item: key || '', rate: val ?? '' }); syncSupply(); renderStorage(); focusIn('kv-sto', STO.length - 1, key ? '.f-rate' : '.f-item'); }
  else { KVS[to].rows.push({ key: key || '', val: val == null ? '' : String(val) }); syncKv(to); renderKv(to, KVS[to].rows.length - 1, key ? 'val' : 'key'); }
  document.dispatchEvent(new Event('goals-changed'));
}

export function renderKv(name, focusRowIndex = -1, focusTarget = 'key') {
  const st = KVS[name];
  const c  = document.getElementById('kv-' + name);
  c.innerHTML = '';

  const keyInputs = [];
  const valInputs = [];

  st.rows.forEach((row, i) => {
    const div  = document.createElement('div');
    div.className = 'kvr';
    const wrap = document.createElement('div'); wrap.className = 'acw';

    // ── Item key input ───────────────────────────────────
    const ki = document.createElement('input');
    ki.type        = 'text';
    ki.placeholder = 'Item…';
    ki.value       = row.key ? itemName(row.key) : '';
    if (row.key && !ALL_ITEMS.includes(row.key)) { ki.classList.add('ac-bad'); ki.title = 'Not an item — pick one from the list'; }
    ki.addEventListener('change', () => {
      const raw   = ki.value.trim().replace(/\s+/g, '_');
      const found = ALL_ITEMS.find(k =>
        k.toLowerCase() === raw.toLowerCase() ||
        itemName(k).toLowerCase() === ki.value.trim().toLowerCase()
      );
      row.key = found || raw;
      if (found) ki.value = itemName(found);
      const bad = !!raw && !found;              // kept as typed, marked for you to fix
      ki.classList.toggle('ac-bad', bad);
      ki.title = bad ? 'Not an item — pick one from the list' : '';
      syncKv(name);
    });
    wrap.appendChild(ki);
    keyInputs.push(ki);

    // ── Rate value input ─────────────────────────────────
    // type="text" so expressions like (240*2+120)/30 can be entered.
    // evalExpr() resolves the expression on blur or Enter; while typing
    // the raw string is stored so the cursor isn't disturbed mid-edit.
    const vi = document.createElement('input');
    vi.type        = 'text';
    vi.inputMode   = 'decimal';
    vi.placeholder = '0';
    vi.style.fontFamily = 'var(--mono)';
    vi.style.fontSize   = '12px';
    vi.value = row.val || '';

    // Resolve expression and commit to row.val
    function commitVal() {
      const result = evalExpr(vi.value);
      if (result !== null) {
        // Round to a sensible precision (up to 6 significant digits)
        const rounded = parseFloat(result.toPrecision(6));
        vi.value  = String(rounded);
        row.val   = vi.value;
      } else if (vi.value.trim() === '') {
        row.val = '';
      }
      // If expression is invalid, leave the field as-is so the user can fix it
      syncKv(name);
    }

    vi.addEventListener('input',  () => { row.val = vi.value; syncKv(name); });
    vi.addEventListener('blur',   commitVal);
    valInputs.push(vi);

    // ── Remove button ────────────────────────────────────
    const rb = document.createElement('button');
    rb.className = 'bi';
    rb.innerHTML = '✕';
    rb.addEventListener('click', () => {
      st.rows.splice(i, 1);
      div.remove();
      syncKv(name);
    });

    vi.placeholder = name === 'obj' ? 'weight' : '/min';
    div.appendChild(kindSelect(name, to => moveGoal(name, row, to)));
    div.appendChild(wrap);
    div.appendChild(vi);

    div.appendChild(rb);
    c.appendChild(div);
  });

  // Wire autocomplete after all inputs exist
  keyInputs.forEach((ki, i) => {
    makeAC(ki, key => {
      st.rows[i].key = key;
      syncKv(name);
      requestAnimationFrame(() => {
        valInputs[i].focus();
        valInputs[i].select();
      });
    });
  });

  // Enter on a value input evaluates the expression, then advances to next row (or appends one)
  valInputs.forEach((vi, i) => {
    vi.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      // Resolve expression first
      const result = evalExpr(vi.value);
      if (result !== null) {
        const rounded = parseFloat(result.toPrecision(6));
        vi.value = String(rounded);
        st.rows[i].val = vi.value;
      } else {
        st.rows[i].val = vi.value;
      }
      syncKv(name);
      if (i < st.rows.length - 1) {
        keyInputs[i + 1].focus();
        keyInputs[i + 1].select();
      } else if (st.rows[i].key) {             // an empty last row adds no more
        st.rows.push({ key: '', val: '' });
        renderKv(name, st.rows.length - 1, 'key');
      } else vi.blur();
    });
  });
  // Backspace in an empty row takes it away, back to the amount above
  keyInputs.forEach((ki, i) => ki.addEventListener('keydown', e => {
    if (e.key !== 'Backspace' || ki.value || valInputs[i].value) return;
    e.preventDefault();
    st.rows.splice(i, 1);
    syncKv(name);
    renderKv(name, i - 1, 'val');
  }));

  // Focus the requested row after render
  if (focusRowIndex >= 0 && focusRowIndex < st.rows.length) {
    requestAnimationFrame(() => {
      const el = focusTarget === 'val' ? valInputs[focusRowIndex] : keyInputs[focusRowIndex];
      if (el) { el.focus(); el.select(); }
    });
  }
}

// ── Add row ───────────────────────────────────────────────
// ── One item's goal, for the goal tree ────────────────────
const GOAL_KV = { obj: 'objective', must: 'must_produce', min: 'min_produce', max: 'max_produce' };
/** What's set for an item: {obj: weight, must, min, max} (only those set). */
export function goalOf(item) {
  const g = {};
  Object.keys(GOAL_KV).forEach(n => {
    const row = KVS[n].rows.find(r => r.key === item);
    if (row) g[n] = evalExpr(String(row.val)) ?? (parseFloat(row.val) || 0);
  });
  return g;
}
/** Set an item's goal — {obj?, must?, min?, max?}; what's left out is cleared. */
export function setGoal(item, g) {
  Object.keys(GOAL_KV).forEach(n => {
    const st = KVS[n];
    st.rows = st.rows.filter(r => r.key !== item);
    if (g[n] != null && g[n] !== '' && !Number.isNaN(+g[n])) st.rows.push({ key: item, val: String(+g[n]) });
    syncKv(n);
    renderKv(n);
  });
}

export function addKv(name) {
  KVS[name].rows.push({ key: '', val: '' });
  renderKv(name, KVS[name].rows.length - 1, 'key');
}


// ══════════════════════════════════════════════════════════
// THE SUPPLY
// ══════════════════════════════════════════════════════════
/**
 * The supply — what a factory is built on, and what it sends on.
 *
 * Resources: the nodes it mines. Pick them on the map (blackboard.js draws it) — each
 * node's purity is known, and one marked as mined by another factory can't be
 * taken twice — or type them in (resource, extractor, purity, how many).
 * Power shards on the extractors decide how much comes out: each takes an
 * extractor 50% higher, three at most; "Spread" puts a number of them where
 * they give the most. Miners run at the tier set in Unlocks.
 * "Fixed rate" is a plain number. ∞ marks a resource unlimited. The rates are
 * the same as supply.py's.
 *
 * From factories: what it takes from other saved factories. The item list is
 * everything they make; the rate starts at what the chosen factory has left —
 * what it makes, less what other factories take and store — and can't go above.
 *
 * To storage: what it sends to storage, out of what it makes — no other
 * factory can take that share. Sent out lists everything it owes; solving
 * makes at least that much.
 *
 * Nodes and imports add up into SC.available_resources, all the solver sees.
 */
const $ = id => document.getElementById(id);
const down = v => Math.floor(v * 1000 + 1e-6) / 1000;   // to 0.001, never above v
const fmt = v => (Math.abs(v - Math.round(v)) < 1e-3 ? Math.round(v) : +v.toFixed(2)).toLocaleString();
// This factory's save key (as handleSave makes it), from the name as typed
export const ownKey = () => keyOf(document.getElementById('sc-name')?.value || SC.name);
export const STORAGE = '@storage';

let NODES = [];       // rows, as SC.resource_nodes
let FROM = [];        // rows, as SC.from_factories
let STO = [];         // rows, as SC.to_storage
let UNLIM = new Set();
let OUTPUTS = null;   // /api/factory-outputs
let PAINTS = [];      // import + storage notes, repainted together (they share what's left)
let CUT = [];         // what the last save cut back
let MOVED = [];       // what the last save took out of other factories' storage

const facName = k => k === STORAGE ? 'Storage' : OUTPUTS?.factories.find(x => x.key === k)?.name || k;

// ── Rates ─────────────────────────────────────────────────
const canon = ex => (/^Miner_Mk\d$/.test(ex) ? 'Miner' : ex);
// The miners this factory is built with: its own tier once saved, else the best unlocked
export const minerOf = () => (MINER_TIERS[SC.miner] ? SC.miner : PROGRESS.miner);
const baseRate = ex => (ex === 'Miner' ? MINER_TIERS[minerOf()] : EXTRACTORS[ex]?.rate);
const clockOf = s => 100 + 50 * Math.min(MAX_SHARDS, Math.max(0, parseInt(s, 10) || 0));
const isWell = n => n.extractor === 'Resource_Well';
const GEO = 'Geothermal_Generator';
const isGeo = n => n.extractor === GEO;
const GEO_MW = { impure: 100, normal: 200, pure: 400 };
export const geoMW = n => (isGeo(n) ? (n.nodes || []).reduce((a, id) => a + (GEO_MW[mapNode(id)?.p] || 0), 0) : 0);

export function nodeRate(n) {
  const e = EXTRACTORS[n.extractor];
  if (!e) return Math.max(0, parseFloat(n.rate) || 0);
  const base = baseRate(n.extractor);
  const cap = r => (e.cap ? Math.min(r, e.cap) : r);
  if (n.nodes?.length) {
    const pur = id => PURITY[mapNode(id)?.p || 'normal'] ?? 1;
    if (isWell(n)) return n.nodes.reduce((s, id) => s + base * pur(id), 0) * clockOf(n.shards) / 100;
    return n.nodes.reduce((s, id) => s + cap(base * pur(id) * clockOf(n.node_shards?.[id] ?? n.shards) / 100), 0);
  }
  const each = cap(base * (e.purity ? PURITY[n.purity || 'normal'] ?? 1 : 1) * clockOf(n.shards) / 100);
  return each * Math.max(0, n.count == null || n.count === '' ? 1 : parseInt(n.count, 10) || 0);
}

// Power shards a row's extractors hold
export function rowShards(n) {
  if (!EXTRACTORS[n.extractor]) return 0;
  if (n.nodes?.length && !isWell(n)) return n.nodes.reduce((s, id) => s + (parseInt(n.node_shards?.[id] ?? n.shards, 10) || 0), 0);
  return (parseInt(n.shards, 10) || 0) * (n.nodes?.length ? 1 : Math.max(0, parseInt(n.count ?? 1, 10) || 0));
}

const resourcePool = () => {     // node resources first, then anything else (a fixed rate)
  const nodes = [...new Set(Object.values(EXTRACTORS).flatMap(e => e.for))];
  return [...nodes, ...ALL_ITEMS.filter(k => !nodes.includes(k))];
};
const extractorsFor = res => Object.entries(EXTRACTORS).filter(([, e]) => e.for.includes(res)).map(([k]) => k);
const defaultExtractor = res => ['Miner', 'Oil_Extractor', 'Water_Extractor', 'Resource_Well']
  .find(k => extractorsFor(res).includes(k)) || 'fixed';
const exName = ex => (ex === 'Miner' ? 'Miner' : EXTRACTORS[ex]?.display || 'Fixed rate');

/**
 * Put `budget` shards where they add the most: every extractor (a map node, a
 * well's pressurizer, or a typed row's extractors together) gains the same per
 * shard up to three, so the biggest gain per shard is filled first. Unlimited
 * resources and fixed rates take none. Returns the shards used.
 */
export function spreadShards(budget) {
  const units = [];
  NODES.forEach(n => {
    const e = EXTRACTORS[n.extractor];
    if (!e || UNLIM.has(n.resource)) return;
    const base = baseRate(n.extractor);
    if (n.nodes?.length && !isWell(n)) {
      n.node_shards = {};
      n.nodes.forEach(id => units.push({ cost: 1, gain: base * (PURITY[mapNode(id)?.p] ?? 1) * 0.5, cap: e.cap,
        top: base * (PURITY[mapNode(id)?.p] ?? 1), set: s => { n.node_shards[id] = s; } }));
    } else if (n.nodes?.length) {
      const sum = n.nodes.reduce((s, id) => s + base * (PURITY[mapNode(id)?.p] ?? 1), 0);
      units.push({ cost: 1, gain: sum * 0.5, set: s => { n.shards = s; } });
    } else {
      const count = Math.max(0, parseInt(n.count ?? 1, 10) || 0);
      const one = base * (e.purity ? PURITY[n.purity || 'normal'] ?? 1 : 1);
      if (count) units.push({ cost: count, gain: one * 0.5, cap: e.cap, top: one, set: s => { n.shards = s; } });
    }
  });
  units.forEach(u => u.set(0));
  // what level s+1 adds over s, for one extractor (a belt or pipe cap can cut the last ones)
  const step = (u, s) => (u.cap ? Math.min(u.cap, u.top * (1 + 0.5 * (s + 1))) - Math.min(u.cap, u.top * (1 + 0.5 * s)) : u.gain);
  const level = new Map(units.map(u => [u, 0]));
  let left = Math.max(0, parseInt(budget, 10) || 0);
  for (;;) {
    let best = null, bestGain = 1e-9;
    units.forEach(u => {
      const s = level.get(u);
      if (s >= MAX_SHARDS || u.cost > left) return;
      const g = step(u, s);
      if (g > bestGain) { best = u; bestGain = g; }
    });
    if (!best) break;
    level.set(best, level.get(best) + 1);
    best.set(level.get(best));
    left -= best.cost;
  }
  syncSupply();
  renderNodes();
  return Math.max(0, parseInt(budget, 10) || 0) - left;
}

// ── What others make and take ─────────────────────────────
// For importing `item` from `fac`: what it makes, who takes how much, what's left.
// row: this row — the factory's other rows for the same item and source count as taken too
function offer(fac, item, row = null) {
  const f = OUTPUTS?.factories.find(x => x.key === fac);
  const made = f?.made[item];
  if (made == null) return null;
  const by = { ...(OUTPUTS.claims[fac]?.[item] || {}) };
  delete by[ownKey()];
  const mine = FROM.filter(r => r !== row && r.factory === fac && r.item === item)
    .reduce((s, r) => s + (parseFloat(r.rate) || 0), 0);
  if (mine > 0) by[ownKey()] = mine;
  const others = Object.values(by).reduce((s, v) => s + v, 0), stored = by[STORAGE] || 0;
  // room: what's free, and what it sends to storage (an import past what's free takes it out of storage)
  return { made, by, left: Math.max(0, made - others), stored, room: Math.max(0, made - others + stored), stale: f.stale, solved: f.solved };
}

// What this factory makes now: its current plan, else its saved one
function ownMade() {
  if (RESULT && String(RESULT.status || '').startsWith('Optimal')) {
    const m = {};
    Object.entries(RESULT.sink_nodes || {}).forEach(([k, v]) => { if (v > 1e-4) m[k] = v; });
    Object.entries({ ...(RESULT.surplus_intermediates || {}), ...(RESULT.error_sinks || {}) })
      .forEach(([k, v]) => { if (v > 1e-4 && !(k in m)) m[k] = v; });
    return m;
  }
  return OUTPUTS?.factories.find(x => x.key === ownKey())?.made || {};
}

// For storing `item`: what this factory makes, less what others import, less other storage rows
function storeOffer(item, row = null) {
  const made = ownMade()[item];
  if (made == null) return null;
  const by = { ...(OUTPUTS?.claims[ownKey()]?.[item] || {}) };
  delete by[STORAGE];
  const others = Object.values(by).reduce((s, v) => s + v, 0);
  const mine = STO.filter(r => r !== row && r.item === item).reduce((s, r) => s + (parseFloat(r.rate) || 0), 0);
  return { made, by, mine, left: Math.max(0, made - others - mine) };
}

const makersOf = item => (OUTPUTS?.factories || []).filter(f => f.key !== ownKey() && f.made[item] != null);
const madeItems = () => {
  const s = new Set();
  (OUTPUTS?.factories || []).forEach(f => { if (f.key !== ownKey()) Object.keys(f.made).forEach(i => s.add(i)); });
  return [...s].sort((a, b) => itemName(a).localeCompare(itemName(b)));
};
// Text typed in a row's item box that isn't an item yet: kept across redraws, never saved
const TYPED = new WeakMap();
// What was last clicked: leaving an item box for its own rate box, you're about to type the rate
let LAST_DOWN = null;
document.addEventListener('mousedown', e => { LAST_DOWN = e.target; }, true);
// What a storage row can take: what this factory makes, then its goals, then any item (solving makes it)
const storeItems = () => {
  const first = [...ownItems(), ...Object.keys({ ...SC.objective, ...SC.must_produce, ...SC.min_produce })];
  return [...new Set([...first, ...ALL_ITEMS])];
};
const ownItems = () => Object.keys(ownMade()).filter(i => i !== 'Power').sort((a, b) => itemName(a).localeCompare(itemName(b)));
// What other factories' own nodes give that their plans don't use, with what's
// still free of it (others' imports off) and what this factory brings already
function spareOffers() {
  const out = [];
  (OUTPUTS?.factories || []).forEach(f => {
    if (f.key === ownKey()) return;
    Object.keys(f.spare || {}).forEach(item => {
      const o = offer(f.key, item);
      if (!o) return;
      const mine = FROM.filter(r => r.factory === f.key && r.item === item).reduce((a, r) => a + (parseFloat(r.rate) || 0), 0);
      const ids = Object.entries(OUTPUTS.nodes || {}).filter(([, k]) => k === f.key).map(([id]) => id);   // the map keeps its own of `item`
      // what's free for this factory: what's left once the others take theirs (its own rows count back in)
      out.push({ factory: f.key, name: f.name, item, left: o.left + mine, mine, ids, stale: f.stale });
    });
  });
  return out;
}

// Map nodes other factories mine: id → factory name
const nodesTaken = () => Object.fromEntries(Object.entries(OUTPUTS?.nodes || {})
  .filter(([, k]) => k !== ownKey()).map(([id, k]) => [id, facName(k)]));

export function refreshOutputs() {
  return fetchFactoryOutputs().then(d => { OUTPUTS = d; renderNodes(); renderFrom(); renderStorage(); renderGeo(); }).catch(() => {});
}

// ── Load / sync ───────────────────────────────────────────
let wired = false;
export function loadSupply() {
  if (!wired) {
    wired = true;
    // renaming changes which factory this is, so whose claims count
    $('sc-name')?.addEventListener('change', () => { renderFrom(); renderStorage(); });
    // a new miner tier changes every miner's rate
    document.addEventListener('progress-changed', () => { syncSupply(); renderNodes(); });
  }
  UNLIM = new Set(SC.unlimited_resources || []);
  if (Array.isArray(SC.resource_nodes)) NODES = SC.resource_nodes.map(n => {
    const r = { ...n, extractor: canon(n.extractor) };
    if (r.clock != null && r.shards == null) r.shards = Math.min(MAX_SHARDS, Math.max(0, Math.round((r.clock - 100) / 50)));
    delete r.clock;
    return r;
  });
  else   // saved before nodes: each rate becomes a fixed row
    NODES = Object.entries(SC.available_resources || {}).map(([resource, rate]) =>
      ({ resource, extractor: 'fixed', rate: +rate }));
  FROM = (SC.from_factories || []).map(f => ({ ...f }));
  STO = (SC.to_storage || []).map(f => ({ ...f }));
  if ($('sh-spread')) $('sh-spread').value = SC.extractor_shards ?? '';
  CUT = [];
  syncSupply();
  renderNodes(); renderFrom(); renderStorage();
  if (NODES.some(n => n.nodes?.length)) loadMap().then(() => { syncSupply(); renderNodes(); });
  refreshOutputs();
}

export function syncSupply() {
  SC.resource_nodes = NODES.filter(n => n.resource).map(n => {
    if (isGeo(n)) return { resource: 'Geyser', extractor: GEO, nodes: [...n.nodes] };
    if (!EXTRACTORS[n.extractor]) return { resource: n.resource, extractor: 'fixed', rate: parseFloat(n.rate) || 0 };
    if (n.nodes?.length) return isWell(n)
      ? { resource: n.resource, extractor: n.extractor, nodes: [...n.nodes], shards: parseInt(n.shards, 10) || 0 }
      : { resource: n.resource, extractor: n.extractor, nodes: [...n.nodes],
          node_shards: Object.fromEntries(n.nodes.map(id => [id, parseInt(n.node_shards?.[id] ?? n.shards, 10) || 0])) };
    const r = { resource: n.resource, extractor: n.extractor, count: parseInt(n.count ?? 1, 10) || 0, shards: parseInt(n.shards, 10) || 0 };
    if (EXTRACTORS[n.extractor].purity) r.purity = n.purity || 'normal';
    if (n.at) r.at = [...n.at];          // a water-extractor pin on the map
    return r;
  });
  SC.from_factories = FROM.filter(f => f.item && f.factory)
    .map(f => ({ item: f.item, factory: f.factory, rate: parseFloat(f.rate) || 0 }));
  SC.to_storage = STO.filter(t => t.item).map(t => ({ item: t.item, rate: parseFloat(t.rate) || 0 }));
  const av = {};
  NODES.forEach(n => { if (n.resource && !isGeo(n)) av[n.resource] = (av[n.resource] || 0) + nodeRate(n); });
  SC.from_factories.forEach(f => { av[f.item] = (av[f.item] || 0) + f.rate; });
  Object.keys(av).forEach(k => { av[k] = +av[k].toFixed(6); });
  SC.available_resources = av;
  SC.unlimited_resources = [...UNLIM].filter(r => r in av);
  renderTotals();
}

// ── Resources (nodes) ─────────────────────────────────────
const opt = (v, label, on) => `<option value="${v}" ${on ? 'selected' : ''}>${label}</option>`;
const shardOpts = s => [...Array(MAX_SHARDS + 1).keys()].map(k => opt(k, `⚡${k} · ${clockOf(k)}%`, k === (parseInt(s, 10) || 0))).join('');

// "2P 1N" — pure, normal, impure counts
function mixShort(ids) {
  const c = {};
  ids.forEach(id => { const p = mapNode(id)?.p || 'normal'; c[p] = (c[p] || 0) + 1; });
  return ['pure', 'normal', 'impure'].filter(p => c[p]).map(p => `${c[p]}${p[0].toUpperCase()}`).join(' ');
}
function purityMix(ids) {
  const c = {};
  ids.forEach(id => { const p = mapNode(id)?.p || 'normal'; c[p] = (c[p] || 0) + 1; });
  return ['pure', 'normal', 'impure'].filter(p => c[p]).map(p => `${c[p]} ${p}`).join(', ');
}

// Enter in a row's amount: keep it, then on to the next row's item — or,
// after the last row (one with an item), a new row. Item → amount is the
// autocomplete's pick; so the keyboard goes down a list without the mouse.
// Backspace in an empty row removes it.
function enterNext(input, box, add) {
  input?.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const rows = [...$(box).querySelectorAll('.nrow')], row = input.closest('.nrow');
    const filled = row.querySelector('input.f-item, input.n-res')?.value.trim() ?? true;
    input.blur();                                      // commits it
    const next = rows.slice(rows.indexOf(row) + 1).map(x => x.querySelector('input.f-item, input.n-res')).find(Boolean);
    if (next) { next.focus(); next.select(); } else if (filled) add();
  });
  // Backspace in an empty row takes it away, back to the amount above
  const item = input?.closest('.nrow').querySelector('input.f-item, input.n-res');
  item?.addEventListener('keydown', e => {
    if (e.key !== 'Backspace' || item.value || (input.value && !input.matches('.n-ct'))) return;   // a count is only its default
    e.preventDefault();
    const rows = [...$(box).querySelectorAll('.nrow')], i = rows.indexOf(item.closest('.nrow'));
    item.closest('.nrow').querySelector('.n-x').click();
    const prev = [...$(box).querySelectorAll('.nrow')].slice(0, i).reverse()
      .map(x => x.querySelector('.f-rate, .n-rate-in, .n-ct')).find(Boolean);
    if (prev) { prev.focus(); prev.select?.(); }
  });
}
const focusIn = (box, i, sel) => requestAnimationFrame(() => {
  const el = $(box)?.querySelectorAll('.nrow')[i]?.querySelector(sel);
  if (el) { el.focus(); el.select?.(); }
});

// Built with older miners than you've unlocked: how many, what upgrading
// them gives — kept as built (supply and power true) until you upgrade
function minerNote(c) {
  const tiers = Object.keys(MINER_TIERS), mine = minerOf(), best = PROGRESS.miner;
  if (tiers.indexOf(mine) >= tiers.indexOf(best)) return;
  const miners = NODES.filter(n => n.extractor === 'Miner' && n.resource);
  const count = miners.reduce((a, n) => a + (n.nodes?.length || Math.max(0, parseInt(n.count ?? 1, 10) || 0)), 0);
  if (!count) return;
  const gain = {};
  miners.forEach(n => {
    const now = nodeRate(n);
    SC.miner = best; const up = nodeRate(n); SC.miner = mine;
    gain[n.resource] = (gain[n.resource] || 0) + up - now;
  });
  const el = document.createElement('div');
  el.className = 'n-up';
  el.innerHTML = `<span>⛏ <b>${count} miner${count > 1 ? 's' : ''}</b> ${count > 1 ? 'are' : 'is'} ${mine.replace('Mk', 'Mk.')} —
    ${best.replace('Mk', 'Mk.')} gives ${Object.entries(gain).filter(([, v]) => v > 0.05).map(([k, v]) => `+${fmt(v)} ${itemName(k)}`).join(', ')}</span>
    <button class="bsm act" title="Rebuild them as ${best.replace('Mk', 'Mk.')}: more ore, more power — solve again after">Upgrade</button>`;
  el.querySelector('button').addEventListener('click', () => {
    SC.miner = best;
    syncSupply(); renderNodes();
    document.dispatchEvent(new Event('supply-changed'));
  });
  c.appendChild(el);
}

function renderNodes(focus = -1, what = '.n-res') {
  const c = $('kv-res');
  if (!c) return;
  c.innerHTML = '';
  minerNote(c);
  const taken = nodesTaken();
  NODES.forEach((n, i) => {
    const row = document.createElement('div');
    row.className = 'nrow';
    const e = EXTRACTORS[n.extractor];
    const unl = UNLIM.has(n.resource);
    const map = n.nodes?.length > 0;
    const clash = map ? n.nodes.filter(id => taken[id]) : [];
    const who = clash.length ? `<div class="n-sh n-warn">${clash.length} mined by ${[...new Set(clash.map(id => taken[id]))].join(', ')}</div>` : '';
    if (map && isGeo(n)) {
      row.innerHTML = `
        <div class="nrow-c">
          <span class="n-map-res">Geothermal</span>
          <span class="n-mix" title="${purityMix(n.nodes)}">${mixShort(n.nodes)}</span>
          <span class="n-rate" title="Geysers swing between half and 1.5× this; the average is counted. It adds to the power cap.">≈${fmt(geoMW(n))} MW</span>
          <button class="bi n-edit" title="Edit on the map">🗺</button>
          <button class="bi n-x" title="Remove">✕</button>
        </div>${who}`;
      row.querySelector('.n-edit').addEventListener('click', () => pickOnMap('Geyser'));
    } else if (map) {
      const sh = rowShards(n);
      row.innerHTML = `
        <div class="nrow-c">
          <span class="n-map-res">${itemName(n.resource)}</span>
          <span class="n-mix" title="${isWell(n) ? `${n.nodes.length} satellites: ` : ''}${purityMix(n.nodes)}">${isWell(n) ? 'well ' : ''}${mixShort(n.nodes)}</span>
          ${isWell(n) ? `<select class="n-sh-sel" title="Shards on the pressurizer">${shardOpts(n.shards)}</select>`
                      : sh ? `<span class="n-mix" title="Power shards on these extractors">⚡${sh}</span>` : ''}
          <span class="n-rate">${unl ? '∞' : `${fmt(nodeRate(n))}/min`}</span>
          <button class="bi n-edit" title="Edit on the map">🗺</button>
          <button class="bi binf ${unl ? 'on' : ''}" title="${unl ? 'Unlimited — click to use the rate' : 'Unlimited (no cap, not scored)'}">∞</button>
          <button class="bi n-x" title="Remove">✕</button>
        </div>${who}`;
      row.querySelector('.n-edit').addEventListener('click', () => pickOnMap(n.resource));
      row.querySelector('.n-sh-sel')?.addEventListener('change', ev => { n.shards = +ev.target.value; syncSupply(); renderNodes(); });
    } else {
      row.innerHTML = `
        <div class="nrow-1">
          <div class="acw"><input type="text" class="n-res" placeholder="Resource…" value="${n.resource ? itemName(n.resource) : ''}"/></div>
          <select class="n-ex">${[...extractorsFor(n.resource).map(k => opt(k, exName(k), k === n.extractor)),
            opt('fixed', 'Fixed rate', !e)].join('')}</select>
          <button class="bi binf ${unl ? 'on' : ''}" title="${unl ? 'Unlimited — click to use the rate' : 'Unlimited (no cap, not scored)'}">∞</button>
          <button class="bi n-x" title="Remove">✕</button>
        </div>
        <div class="nrow-2">${e ? `
          ${e.purity ? `<select class="n-pu">${Object.keys(PURITY).map(p => opt(p, p[0].toUpperCase() + p.slice(1), p === (n.purity || 'normal'))).join('')}</select>` : ''}
          <label>× <input type="number" class="n-ct" min="0" step="1" value="${n.count ?? 1}" title="How many"/></label>
          <select class="n-sh-sel" title="Power shards on each">${shardOpts(n.shards)}</select>
          ${n.at ? `<button class="bsm n-edit" title="A pin on the map at ${n.at.join(', ')} m">📍 map</button>` : ''}
          <span class="n-rate">${unl ? '∞' : `= ${fmt(nodeRate(n))}/min`}</span>`
        : `<input type="text" inputmode="decimal" class="n-rate-in" placeholder="/min" value="${n.rate ?? ''}"/><span class="n-rate">/min</span>`}
        </div>`;
      const ri = row.querySelector('.n-res');
      const setRes = key => {
        n.resource = key;
        if (n.extractor !== 'fixed' && !extractorsFor(key).includes(n.extractor)) n.extractor = defaultExtractor(key);
        syncSupply(); renderNodes(i, n.extractor === 'fixed' ? '.n-rate-in' : '.n-ct');
      };
      makeAC(ri, setRes, null, resourcePool);
      ri.addEventListener('change', () => {
        const v = ri.value.trim().toLowerCase();
        const k = ALL_ITEMS.find(x => x.toLowerCase() === v.replace(/\s+/g, '_') || itemName(x).toLowerCase() === v);
        if (k && k !== n.resource) setRes(k);
      });
      row.querySelector('.n-ex').addEventListener('change', ev => {
        const prev = nodeRate(n);
        n.extractor = ev.target.value;
        if (n.extractor === 'fixed') n.rate = +prev.toFixed(3);
        else { n.count ??= 1; n.shards ??= 0; n.purity ??= 'normal'; }
        syncSupply(); renderNodes();
      });
      row.querySelector('.n-edit')?.addEventListener('click', () => pickOnMap('Water'));
      const repaint = () => { syncSupply(); row.querySelector('.n-rate').textContent = unl ? '∞' : `= ${fmt(nodeRate(n))}/min`; renderShardTotal(); };
      row.querySelector('.n-pu')?.addEventListener('change', ev => { n.purity = ev.target.value; repaint(); });
      row.querySelector('.n-ct')?.addEventListener('input', ev => { n.count = ev.target.value; repaint(); });
      row.querySelector('.n-sh-sel')?.addEventListener('change', ev => { n.shards = +ev.target.value; repaint(); });
      const rin = row.querySelector('.n-rate-in');
      rin?.addEventListener('input', () => { n.rate = rin.value; syncSupply(); });
      rin?.addEventListener('blur', () => {
        const v = evalExpr(rin.value);
        if (v !== null) { rin.value = n.rate = parseFloat(v.toPrecision(6)); syncSupply(); }
      });
      if (unl) row.querySelectorAll('.nrow-2 input, .nrow-2 select').forEach(x => { x.disabled = true; });
      enterNext(row.querySelector('.n-rate-in, .n-ct'), 'kv-res', addNode);
      if (i === focus) focusIn('kv-res', i, what);
    }
    row.querySelector('.binf')?.addEventListener('click', () => {
      if (!n.resource) return;
      UNLIM.has(n.resource) ? UNLIM.delete(n.resource) : UNLIM.add(n.resource);
      syncSupply(); renderNodes();
    });
    row.querySelector('.n-x').addEventListener('click', () => { NODES.splice(i, 1); syncSupply(); renderNodes(); });
    c.appendChild(row);
  });
  renderShardTotal();
  renderTotals();
}

const extractorShards = () => NODES.reduce((s, r) => s + (UNLIM.has(r.resource) ? 0 : rowShards(r)), 0);

function renderShardTotal() {
  const el = $('sh-total');
  if (el) {
    const n = extractorShards();
    el.textContent = n ? `${n} on extractors` : '';
  }
  renderGeo();
}

// Geysers' power, beside the power cap it adds to
function renderGeo() {
  const geo = $('geo-note');
  if (!geo) return;
  const mw = NODES.reduce((a, n) => a + geoMW(n), 0);
  geo.textContent = mw ? `+ ${fmt(mw)} geothermal` : '';
}

export function addNode() {
  NODES.push({ resource: '', extractor: 'Miner', purity: 'normal', count: 1, shards: 0 });
  renderNodes(NODES.length - 1);
}

// Map rows: one per resource for miners and oil extractors, one per well
// Map rows: one per resource for miners and oil extractors, one per well, one
// for the geothermal generators; water pins are water-extractor rows with a place
export function pickOnMap(resource = null) {
  const picked = new Set(), shards = {};
  NODES.filter(n => n.nodes?.length).forEach(n => n.nodes.forEach(id => {
    picked.add(id);
    if (isGeo(n)) return;
    if (isWell(n)) shards[mapNode(id)?.w || id] = parseInt(n.shards, 10) || 0;
    else shards[id] = parseInt(n.node_shards?.[id] ?? n.shards, 10) || 0;
  }));
  const pins = NODES.filter(n => n.at).map(n => ({ x: n.at[0], y: n.at[1], count: parseInt(n.count ?? 1, 10) || 1, shards: parseInt(n.shards, 10) || 0 }));
  openMapPicker({
    // the nodes this factory has are its own, whatever it's saved under now
    resource, picked, shards, pins, taken: Object.fromEntries(Object.entries(nodesTaken()).filter(([id]) => !picked.has(id))), minerRate: MINER_TIERS[minerOf()], spare: spareOffers(),
    onApply: (ids, sh, newPins, brought = []) => {
      // what's brought from other factories' unused nodes: their import rows here
      brought.forEach(b => {
        const rows = FROM.filter(r => r.factory === b.factory && r.item === b.item);
        if (b.rate > 1e-6) {
          if (rows.length) { rows[0].rate = down(b.rate); rows.slice(1).forEach(r => FROM.splice(FROM.indexOf(r), 1)); }
          else FROM.push({ item: b.item, factory: b.factory, rate: down(b.rate) });
        } else rows.forEach(r => FROM.splice(FROM.indexOf(r), 1));
      });
      if (brought.length) renderFrom();
      const kept = NODES.filter(n => !n.nodes?.length && !n.at);
      const byRes = {}, wells = {}, geysers = [];
      [...ids].forEach(id => {
        const m = mapNode(id);
        if (!m) return;
        if (m.r === 'Geyser') geysers.push(id);
        else if (m.w) (wells[m.w] = wells[m.w] || { resource: m.r, nodes: [] }).nodes.push(id);
        else (byRes[m.r] = byRes[m.r] || []).push(id);
      });
      const rows = [
        ...Object.entries(byRes).map(([r, list]) => ({ resource: r, extractor: r === 'Crude_Oil' ? 'Oil_Extractor' : 'Miner',
          nodes: list, node_shards: Object.fromEntries(list.map(id => [id, sh[id] || 0])) })),
        ...Object.entries(wells).map(([w, x]) => ({ resource: x.resource, extractor: 'Resource_Well', nodes: x.nodes, shards: sh[w] || 0 })),
        ...newPins.map(p => ({ resource: 'Water', extractor: 'Water_Extractor', count: p.count, shards: p.shards || 0, at: [p.x, p.y] })),
      ].sort((a, b) => itemName(a.resource).localeCompare(itemName(b.resource)));
      if (geysers.length) rows.push({ resource: 'Geyser', extractor: GEO, nodes: geysers });
      NODES = [...rows, ...kept];
      syncSupply(); renderNodes();
    },
  });
}

// One line per resource when several rows add up, or imports join in
function renderTotals() {
  const el = $('res-total');
  if (!el) return;
  const av = SC.available_resources || {};
  const rows = {};
  NODES.forEach(n => { if (n.resource) rows[n.resource] = (rows[n.resource] || 0) + 1; });
  FROM.forEach(f => { if (f.item && f.factory) rows[f.item] = (rows[f.item] || 0) + 1; });
  const multi = Object.keys(rows).filter(k => rows[k] > 1);
  el.innerHTML = multi.length ? 'Total: ' + multi.map(k =>
    `${itemName(k)} <b>${UNLIM.has(k) ? '∞' : fmt(av[k] || 0)}</b>`).join(' · ') : '';
}

// ── From factories ────────────────────────────────────────
function renderFrom(focus = -1, what = '.f-rate') {
  const c = $('kv-from');
  if (!c) return;
  c.innerHTML = '';
  PAINTS = PAINTS.filter(p => p.storage);
  if (CUT.length) {
    c.insertAdjacentHTML('beforeend', `<p class="n-hint n-warn">Saved with less than asked — already taken: ${
      CUT.map(x => x.kind === 'node' ? `a ${itemName(x.item || '')} node (mined by ${facName(x.factory)})`
        : `${itemName(x.item)}${x.kind === 'storage' ? ' to storage' : ` from ${facName(x.factory)}`} ${fmt(x.asked)} → ${fmt(x.rate)}`).join('; ')}.</p>`);
  }
  if (MOVED.length) {
    c.insertAdjacentHTML('beforeend', `<p class="n-hint">Moved out of storage: ${MOVED.map(m => `${fmt(m.rate)} ${itemName(m.item)} from ${facName(m.factory)}`).join('; ')} — saved there too.</p>`);
  }
  if (OUTPUTS && !madeItems().length && !FROM.length)
    c.insertAdjacentHTML('beforeend', '<p class="n-hint">Nothing yet — solve and save another factory first.</p>');
  FROM.forEach((f, i) => {
    const row = document.createElement('div');
    row.className = 'nrow';
    const makers = makersOf(f.item);
    row.innerHTML = `
      <div class="nrow-1 nrow-from">
        <div class="acw"><input type="text" class="f-item" placeholder="Item…" value="${f.item ? itemName(f.item) : TYPED.get(f) || ''}"/></div>
        <input type="text" inputmode="decimal" class="f-rate" placeholder="/min" value="${f.rate ?? ''}"/>
        <button class="bi n-x" title="Remove">✕</button>
      </div>
      <div class="nrow-2">
        <select class="f-fac">${f.factory ? '' : opt('', 'From factory…', true)}${makers.map(m => opt(m.key, m.name, m.key === f.factory)).join('')}
          ${f.factory && !makers.some(m => m.key === f.factory) ? opt(f.factory, `${facName(f.factory)} (doesn't make it now)`, true) : ''}</select>
        <span class="n-rate f-note"></span>
        <button class="bsm f-use" style="display:none" title="Take what's left instead">use</button>
      </div>`;
    const note = row.querySelector('.f-note'), rin = row.querySelector('.f-rate'), use = row.querySelector('.f-use');
    const paint = () => {
      const o = f.factory ? offer(f.factory, f.item, f) : null;
      note.classList.remove('n-warn');
      use.style.display = 'none';
      if (!f.factory || !o) {
        // a row without a factory to come from isn't saved: say so
        note.textContent = f.factory ? (OUTPUTS ? 'not made there now' : '')
          : f.item ? (makersOf(f.item).length ? 'pick the factory it comes from' : 'no saved factory makes it now — not saved') : '';
        if (note.textContent) note.classList.add('n-warn');
        note.title = note.textContent;
        return;
      }
      const takers = Object.keys(o.by).filter(k => k !== ownKey()).map(facName);
      note.textContent = (o.left < 1e-6 && takers.length ? `all taken by ${takers.join(', ')}` : `up to ${fmt(o.left)}`)
        + (o.stale ? ' · old plan' : !o.solved ? ' · not solved' : '');
      note.title = [`${facName(f.factory)} makes ${fmt(o.made)}/min`
        + (o.stale ? ' (its last plan — it changed since)' : !o.solved ? ' (its declared rate — not solved)' : ''),
        ...Object.entries(o.by).map(([k, v]) => `${k === ownKey() ? 'Your other rows take' : `${facName(k)} ${k === STORAGE ? 'gets' : 'takes'}`} ${fmt(v)}`)].join('\n');
      const want = parseFloat(f.rate) || 0, over = want - o.room;
      if (over > 1e-3) {
        note.classList.add('n-warn');
        note.textContent = `${fmt(over)} over — ${note.textContent}${o.stored ? ` + ${fmt(o.stored)} stored` : ''}`;
        use.style.display = '';
        use.textContent = `use ${fmt(down(o.room))}`;
      } else if (want - o.left > 1e-3) {
        note.textContent = `${fmt(want - o.left)} out of its storage — saving moves it`;
        note.title += `\n${facName(f.factory)} stores ${fmt(o.stored)}: saving takes ${fmt(want - o.left)} of it out of its storage and sends it here.`;
      }
    };
    use.addEventListener('click', () => {
      const o = offer(f.factory, f.item, f);
      if (!o) return;
      f.rate = down(o.room); rin.value = f.rate;
      syncSupply(); PAINTS.forEach(p => p());
    });
    const setItem = key => {
      f.item = key;
      const ms = makersOf(key);
      if (!ms.some(m => m.key === f.factory)) f.factory = ms.length === 1 ? ms[0].key : '';
      if (f.factory) f.rate = down(offer(f.factory, key, f).left);
      syncSupply(); renderFrom(ms.length > 1 ? -1 : i);
      if (ms.length > 1) requestAnimationFrame(() => $('kv-from').querySelectorAll('.nrow')[i]?.querySelector('.f-fac')?.focus());
    };
    makeAC(row.querySelector('.f-item'), key => { TYPED.delete(f); setItem(key); }, null, madeItems,
      { commit: true, current: () => f.item,
        onCommit: key => {   // in place: the factory list for this item, and its rate if none yet
          f.item = key; TYPED.delete(f);
          const ms = makersOf(key);
          if (!ms.some(m => m.key === f.factory)) f.factory = ms.length === 1 ? ms[0].key : '';
          const sel = row.querySelector('.f-fac');
          sel.innerHTML = (f.factory ? '' : opt('', ms.length ? 'From factory…' : 'No saved factory makes it', true))
            + ms.map(m => opt(m.key, m.name, m.key === f.factory)).join('');
          if (f.factory && !(parseFloat(f.rate) > 0) && LAST_DOWN !== rin) rin.value = f.rate = down(offer(f.factory, key, f).left);
          syncSupply(); PAINTS.forEach(p => p());
        },
        onType: v => { TYPED.set(f, v); if (f.item && v.trim() !== itemName(f.item)) { f.item = ''; syncSupply(); } } });
    row.querySelector('.f-fac').addEventListener('change', ev => {
      f.factory = ev.target.value;
      const of = offer(f.factory, f.item, f);
      if (of) f.rate = down(of.left);
      syncSupply(); renderFrom(i, '.f-fac');   // arrows step through the list; Enter goes on
    });
    rin.addEventListener('input', () => { f.rate = rin.value; syncSupply(); PAINTS.forEach(p => p()); });
    rin.addEventListener('blur', () => {
      let v = evalExpr(rin.value);
      if (v === null) return;
      const of = f.factory && offer(f.factory, f.item, f);
      if (of) v = Math.min(v, of.room);            // no more than that factory has left, its storage too
      rin.value = f.rate = parseFloat(Math.max(0, v).toPrecision(6));
      syncSupply(); PAINTS.forEach(p => p());
    });
    row.querySelector('.f-fac').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); rin.focus(); rin.select(); } });
    enterNext(rin, 'kv-from', addFrom);
    row.querySelector('.n-x').addEventListener('click', () => { FROM.splice(i, 1); syncSupply(); renderFrom(); });
    PAINTS.push(paint);
    paint();
    c.appendChild(row);
    if (i === focus) focusIn('kv-from', i, what);
  });
  renderTotals();
}

export function addFrom() {
  FROM.push({ item: '', factory: '', rate: '' });
  renderFrom();
  requestAnimationFrame(() => [...$('kv-from').querySelectorAll('.nrow')].pop()?.querySelector('.f-item')?.focus());
}

// Everything the other factories have left, as imports — a start for a factory built on leftovers
export function addLeftovers() {
  let n = 0;
  (OUTPUTS?.factories || []).forEach(fac => {
    if (fac.key === ownKey()) return;
    Object.keys(fac.made).forEach(item => {
      if (FROM.some(r => r.factory === fac.key && r.item === item)) return;
      const o = offer(fac.key, item);
      if (o && o.left > 1e-3) { FROM.push({ item, factory: fac.key, rate: down(o.left) }); n++; }
    });
  });
  syncSupply(); renderFrom();
  return n;
}

// ── To storage, and what's sent out ───────────────────────
function renderStorage(focus = -1) {
  const c = $('kv-sto');
  if (!c) return;
  c.innerHTML = '';
  PAINTS = PAINTS.filter(p => !p.storage);
  STO.forEach((t, i) => {
    const row = document.createElement('div');
    row.className = 'nrow';
    row.innerHTML = `
      <div class="nrow-1 nrow-from nrow-sto">
        <div class="acw"><input type="text" class="f-item" placeholder="Item it makes…" value="${t.item ? itemName(t.item) : TYPED.get(t) || ''}"/></div>
        <input type="text" inputmode="decimal" class="f-rate" placeholder="/min" value="${t.rate ?? ''}"/>
        <button class="bi n-x" title="Remove">✕</button>
      </div>
      <div class="nrow-2"><span class="n-rate f-note"></span></div>`;
    const note = row.querySelector('.f-note'), rin = row.querySelector('.f-rate');
    row.querySelector('.nrow-1').prepend(kindSelect('sto', to => { if (to !== 'sto') moveGoal('sto', t, to); }));
    const paint = () => {
      const o = t.item ? storeOffer(t.item, t) : null;
      note.classList.remove('n-warn');
      if (!t.item) { note.textContent = ''; return; }
      if (!o) {
        const solved = RESULT && String(RESULT.status || '').startsWith('Optimal');
        note.textContent = solved ? "its plan doesn't make it — see the issues" : 'not made here yet — solve to check';
        note.title = 'Storage is taken out of what this factory makes; solving makes at least this much of it';
        note.classList.add('n-warn'); return;
      }
      note.textContent = `up to ${fmt(o.left)}`;
      note.title = [`This factory makes ${fmt(o.made)}/min`,
        ...Object.entries(o.by).map(([k, v]) => `${facName(k)} takes ${fmt(v)}`),
        ...(o.mine ? [`Your other storage rows: ${fmt(o.mine)}`] : [])].join('\n');
      const over = (parseFloat(t.rate) || 0) - o.left;
      if (over > 1e-3) { note.classList.add('n-warn'); note.textContent = `${fmt(over)} over — ${note.textContent}`; }
    };
    paint.storage = true;
    makeAC(row.querySelector('.f-item'), key => {
      t.item = key; TYPED.delete(t);
      const o = storeOffer(key, t);
      if (o && !(parseFloat(t.rate) > 0)) t.rate = down(o.left);   // a rate you typed stays
      syncSupply(); renderStorage(i);
    }, null, storeItems, { commit: true, current: () => t.item,
      onCommit: key => {
        t.item = key; TYPED.delete(t);
        const o = storeOffer(key, t);
        if (o && !(parseFloat(t.rate) > 0) && LAST_DOWN !== rin) rin.value = t.rate = down(o.left);
        syncSupply(); PAINTS.forEach(p => p()); renderSentOut();
      },
      onType: v => { TYPED.set(t, v); if (t.item && v.trim() !== itemName(t.item)) { t.item = ''; syncSupply(); } } });
    rin.addEventListener('input', () => { t.rate = rin.value; syncSupply(); PAINTS.forEach(p => p()); renderSentOut(); });
    rin.addEventListener('blur', () => {
      let v = evalExpr(rin.value);
      if (v === null) return;
      const o = t.item && storeOffer(t.item, t);
      if (o) v = Math.min(v, o.left);
      rin.value = t.rate = parseFloat(Math.max(0, v).toPrecision(6));
      syncSupply(); PAINTS.forEach(p => p()); renderSentOut();
    });
    enterNext(rin, 'kv-sto', addStorage);
    row.querySelector('.n-x').addEventListener('click', () => { STO.splice(i, 1); syncSupply(); renderStorage(); });
    PAINTS.push(paint);
    paint();
    c.appendChild(row);
  });
  if (focus >= 0) focusIn('kv-sto', focus, '.f-rate');
  renderSentOut();
}

// ── For the goal tree ─────────────────────────────────────
/** What's sent to storage of an item, per minute (0: none). */
export function storageOf(item) {
  return STO.filter(t => t.item === item).reduce((a, t) => a + (parseFloat(t.rate) || 0), 0);
}
/** Send this much of it to storage (0: none). */
export function setStorage(item, rate) {
  STO = STO.filter(t => t.item !== item);
  if (rate > 0) STO.push({ item, rate: +(+rate).toFixed(4) });
  syncSupply(); renderStorage();
}
/** Where to get an item: saved factories with some of it left, most first. */
export function sourcesOf(item) {
  return makersOf(item).map(f => { const o = offer(f.key, item); return { factory: f.key, name: f.name, free: o?.left || 0, stored: o?.stored || 0, left: o?.room || 0, stale: f.stale }; })
    .filter(x => x.left >= 0.01).sort((a, b) => b.left - a.left);
}
/** Bring this much of an item in: an import from a factory, or (none given) a fixed supply. */
export function bringIn(item, rate, factory = null) {
  rate = +(+rate).toFixed(4);
  if (factory) {
    const row = FROM.find(r => r.item === item && r.factory === factory);
    if (row) row.rate = rate; else FROM.push({ item, factory, rate });
    syncSupply(); renderFrom();
  } else {
    const row = NODES.find(n => n.resource === item && n.extractor === 'fixed');
    if (row) row.rate = (parseFloat(row.rate) || 0) + rate; else NODES.push({ resource: item, extractor: 'fixed', rate });
    syncSupply(); renderNodes();
  }
}

export function addStorage() {
  STO.push({ item: '', rate: '' });
  renderStorage();
  requestAnimationFrame(() => [...$('kv-sto').querySelectorAll('.nrow')].pop()?.querySelector('.f-item')?.focus());
}

// Everything this factory owes: other factories' imports from it, and its storage
function renderSentOut() {
  const el = $('sent-out');
  if (!el) return;
  const out = {};
  Object.entries(OUTPUTS?.claims[ownKey()] || {}).forEach(([item, by]) => Object.entries(by).forEach(([k, v]) => {
    if (k !== STORAGE && k !== ownKey() && v > 1e-6) (out[item] = out[item] || []).push([facName(k), v]);
  }));
  STO.forEach(t => { const v = parseFloat(t.rate) || 0; if (t.item && v > 0) (out[t.item] = out[t.item] || []).push(['Storage', v]); });
  const made = ownMade();
  const unmet = RESULT?.owed_unmet || {};
  // Storage rows are listed just above: here only what others take, and storage that falls short
  const items = Object.keys(out).filter(it => {
    if (out[it].some(([n]) => n !== 'Storage')) return true;
    const total = out[it].reduce((a, [, v]) => a + v, 0);
    return (unmet[it] ?? (made[it] != null ? total - made[it] : 0)) > 1e-3;
  }).sort((a, b) => itemName(a).localeCompare(itemName(b)));
  const takers = new Set(Object.values(OUTPUTS?.claims[ownKey()] || {}).flatMap(by => Object.keys(by)).filter(k => k !== STORAGE && k !== ownKey()));
  const again = takers.size && OUTPUTS?.factories.some(f => f.key === ownKey())
    ? `<button class="bsm" id="chain-down" title="Solve this factory, then everything that takes from it, in order">↻ Re-solve this and the ${takers.size} that take from it</button>` : '';
  el.innerHTML = (items.length ? `<div class="n-sent-t">Sent out <span>— solving makes at least this</span></div>` + items.map(it => {
    const total = out[it].reduce((s, [, v]) => s + v, 0);
    const short = unmet[it] ?? (made[it] != null ? total - made[it] : 0);
    return `<div class="n-sent ${short > 1e-3 ? 'n-warn' : ''}"><span>${itemName(it)} <b>${fmt(total)}</b></span>
      <span>${out[it].map(([n, v]) => `${n} ${fmt(v)}`).join(' · ')}${short > 1e-3 ? ` — ${fmt(short)} short` : ''}</span></div>`;
  }).join('') : '') + again + '<div id="chain-side"></div>';
  $('chain-down')?.addEventListener('click', () =>
    document.dispatchEvent(new CustomEvent('resolve-chain', { detail: { keys: [ownKey()] } })));
}

// The server capped some claims on save (another factory got there first)
export function applyCut(res) {
  FROM = (res.from_factories || []).map(f => ({ ...f }));
  STO = (res.to_storage || []).map(f => ({ ...f }));
  if (res.resource_nodes) NODES = res.resource_nodes.map(n => ({ ...n }));
  CUT = res.cut || [];
  MOVED = res.moved || [];
  syncSupply();
  refreshOutputs().then(() => { CUT = []; MOVED = []; });
}

// After a solve: storage offers and sent-out shortfalls follow the new plan
export function onResult() { PAINTS.forEach(p => p()); renderSentOut(); }

// ── For Analysis: where more of a resource is ─────────────
/** Free nodes of a resource (no other factory mines them), nearest this
 *  factory's own nodes first: [{id, p, dist (m) | null, rate}]. */
export function freeNodes(resource, k = 3) {
  return loadMap().then(all => {
    const mine = new Set(NODES.flatMap(n => n.nodes || []));
    const taken = nodesTaken();
    const pts = [...mine].map(mapNode).filter(Boolean);
    const at = pts.length ? [pts.reduce((s, n) => s + n.x, 0) / pts.length, pts.reduce((s, n) => s + n.y, 0) / pts.length] : null;
    const base = resource === 'Crude_Oil' ? EXTRACTORS.Oil_Extractor?.rate : MINER_TIERS[minerOf()];
    return all.filter(n => n.r === resource && !n.w && !mine.has(n.id) && !taken[n.id])
      .map(n => ({ id: n.id, p: n.p, dist: at ? Math.hypot(n.x - at[0], n.y - at[1]) : null, rate: (base || 0) * (PURITY[n.p] ?? 1) }))
      .sort((a, b) => (a.dist ?? 0) - (b.dist ?? 0) || b.rate - a.rate).slice(0, k);
  });
}
/** Mine one more map node here. */
export function takeNode(id) {
  const m = mapNode(id);
  if (!m || m.w) return;
  const ex = m.r === 'Crude_Oil' ? 'Oil_Extractor' : 'Miner';
  const row = NODES.find(n => n.resource === m.r && n.extractor === ex && n.nodes);
  if (row) { if (!row.nodes.includes(id)) row.nodes.push(id); row.node_shards = { ...(row.node_shards || {}), [id]: 0 }; }
  else NODES.push({ resource: m.r, extractor: ex, nodes: [id], node_shards: { [id]: 0 } });
  syncSupply(); renderNodes();
}

/** What saving this plan would leave short: other factories taking more of an
 *  item than it now makes (its own storage counted too).
 *  [{item, short, takers: [names]}] — from the last solve. */
export function shortfalls() {
  if (!RESULT || !String(RESULT.status || '').startsWith('Optimal')) return [];
  const made = ownMade(), out = [];
  Object.entries(OUTPUTS?.claims[ownKey()] || {}).forEach(([item, by]) => {
    const takers = Object.entries(by).filter(([k, v]) => k !== STORAGE && k !== ownKey() && v > 1e-6);
    if (!takers.length) return;
    const total = takers.reduce((s, [, v]) => s + v, 0) + storageOf(item);
    const short = total - (made[item] || 0);
    if (short > 1e-3) out.push({ item, short, takers: takers.map(([k]) => facName(k)) });
  });
  return out;
}

/** For a slider: make a resource's supply this much in all — through its typed
 *  (fixed) rate; false when it has none (nodes give what they give). */
export function setSupplyTotal(item, total) {
  const row = NODES.find(n => n.resource === item && n.extractor === 'fixed');
  if (!row) return false;
  const now = (SC.available_resources || {})[item] || 0;
  row.rate = +Math.max(0, (parseFloat(row.rate) || 0) + total - now).toFixed(3);
  syncSupply(); renderNodes();
  return true;
}
