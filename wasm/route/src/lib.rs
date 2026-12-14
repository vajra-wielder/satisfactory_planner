//! The floor planner's belt router: A* on the 1 m grid, step for step as `astar` in frontend/floors.js
//! (the same costs, the same f32 rounding of what's stored, the same binary heap — so the same belts).
//!
//! Memory the page writes into directly, kept between calls:
//! - grids: each slot a floor's cost grid (f32 a cell; infinity where machines stand)
//! - occ: each slot a floor's cells, how many items' belts run on each (0: none)
//! - mine: the cells the item being routed already runs on (1), set and cleared by the page each call
//! A search's result is the cells from start to end, in `path`.
#![allow(static_mut_refs)]

static mut GRIDS: Vec<Vec<f32>> = Vec::new();
static mut OCC: Vec<Vec<u8>> = Vec::new();
static mut MINE: Vec<u8> = Vec::new();
static mut BEST: Vec<f32> = Vec::new();
static mut FROM: Vec<i32> = Vec::new();
static mut STAMP: Vec<u32> = Vec::new();
static mut GEN: u32 = 0;
static mut HK: Vec<f64> = Vec::new();
static mut HV: Vec<i32> = Vec::new();
static mut PATH: Vec<i32> = Vec::new();

fn slot<T: Clone + Default>(v: &mut Vec<Vec<T>>, i: usize, n: usize) -> *mut T {
    while v.len() <= i { v.push(Vec::new()); }
    if v[i].len() < n { v[i].resize(n, T::default()); }
    v[i].as_mut_ptr()
}

/// Room for a floor's cost grid in slot `i` (n cells); where the page writes it.
#[no_mangle]
pub extern "C" fn grid_ptr(i: u32, n: u32) -> *mut f32 { unsafe { slot(&mut GRIDS, i as usize, n as usize) } }

/// Room for a floor's belt counts in slot `i` (n cells).
#[no_mangle]
pub extern "C" fn occ_ptr(i: u32, n: u32) -> *mut u8 { unsafe { slot(&mut OCC, i as usize, n as usize) } }

/// The routed item's own cells (n cells, all 0 between calls).
#[no_mangle]
pub extern "C" fn mine_ptr(n: u32) -> *mut u8 {
    unsafe { if MINE.len() < n as usize { MINE.resize(n as usize, 0); } MINE.as_mut_ptr() }
}

/// The last search's cells.
#[no_mangle]
pub extern "C" fn path_ptr() -> *const i32 { unsafe { PATH.as_ptr() } }

fn hpush(k: f64, v: i32) {
    unsafe {
        let mut i = HK.len();
        HK.push(k); HV.push(v);
        while i > 0 {
            let q = (i - 1) >> 1;
            if HK[q] <= k { break; }
            HK[i] = HK[q]; HV[i] = HV[q]; i = q;
        }
        HK[i] = k; HV[i] = v;
    }
}

fn hpop() -> i32 {
    unsafe {
        let top = HV[0];
        let k = HK.pop().unwrap();
        let v = HV.pop().unwrap();
        let n = HK.len();
        if n == 0 { return top; }
        let mut i = 0;
        loop {
            let l = 2 * i + 1;
            if l >= n { break; }
            let m = if l + 1 < n && HK[l + 1] < HK[l] { l + 1 } else { l };
            if HK[m] >= k { break; }
            HK[i] = HK[m]; HV[i] = HV[m]; i = m;
        }
        HK[i] = k; HV[i] = v;
        top
    }
}

/// From cell (sx, sy) to (tx, ty) on a w × d floor: the grid in slot `g`, its belts in slot `o`;
/// crossing another item's belt costs `cross`; `hw` weighs the distance left (0.35: a cell can cost that little
/// on the item's own belts; 1 when it has none yet — the same shortest way, found sooner). Returns how many cells the way has (in `path`), or -1.
#[no_mangle]
pub extern "C" fn astar(g: u32, o: u32, w: i32, d: i32, sx: i32, sy: i32, tx: i32, ty: i32, cross: f64, maxn: u32, hw: f64) -> i32 {
    unsafe {
        let c = &GRIDS[g as usize];
        let occ = &OCC[o as usize];
        let s0 = sy * w + sx;
        let t = ty * w + tx;
        PATH.clear();
        if s0 == t { PATH.push(s0); return 1; }
        let n = (w * d * 4) as usize;
        if BEST.len() < n { BEST.resize(n, 0.0); FROM.resize(n, 0); STAMP.resize(n, 0); }
        GEN = GEN.wrapping_add(1);
        if GEN == 0 || GEN > 4_000_000_000 { STAMP.iter_mut().for_each(|x| *x = 0); GEN = 1; }
        let gen = GEN;
        HK.clear(); HV.clear();
        const DX: [i32; 4] = [1, 0, -1, 0];
        const DY: [i32; 4] = [0, 1, 0, -1];
        let h0 = (((sx - tx).abs() + (sy - ty).abs()) as f64) * hw;
        for dd in 0..4 {
            let s = (s0 * 4 + dd) as usize;
            STAMP[s] = gen; BEST[s] = 0.0; FROM[s] = -1;
            hpush(h0, s as i32);
        }
        let mut end: i32 = -1;
        let mut count: u32 = 0;
        while !HK.is_empty() {
            if count >= maxn { break; }
            count += 1;
            let s = hpop();
            let cc = s >> 2;
            let dir = s & 3;
            if cc == t { end = s; break; }
            let x = cc % w;
            let y = cc / w;
            let bs = BEST[s as usize] as f64;
            for nd in 0..4 {
                if nd == (dir + 2) % 4 { continue; }
                let nx = x + DX[nd as usize];
                let ny = y + DY[nd as usize];
                if nx < 0 || ny < 0 || nx >= w || ny >= d { continue; }
                let nc = ny * w + nx;
                let mut step: f64 = if nc == t || nc == s0 { 1.0 } else { c[nc as usize] as f64 };
                if step == f64::INFINITY { continue; }
                if occ[nc as usize] != 0 {
                    step = if MINE[nc as usize] != 0 { step * 0.35 } else { step + cross };
                }
                let gg = bs + step + if nd != dir { 2.0 } else { 0.0 };
                let ns = (nc * 4 + nd) as usize;
                let cur = if STAMP[ns] == gen { BEST[ns] as f64 } else { f64::INFINITY };
                if gg < cur {
                    STAMP[ns] = gen; BEST[ns] = gg as f32; FROM[ns] = s;
                    hpush(gg + (((nx - tx).abs() + (ny - ty).abs()) as f64) * hw, ns as i32);
                }
            }
        }
        if end < 0 { return -1; }
        let mut s = end;
        loop {
            PATH.push(s >> 2);
            let f = FROM[s as usize];
            if f < 0 { break; }
            s = f;
        }
        PATH.reverse();
        PATH.len() as i32
    }
}
