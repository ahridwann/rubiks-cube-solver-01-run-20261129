// Rubik's Cube solver — own Kociemba two-phase implementation (written from
// knowledge of the algorithm; move geometry follows the competition's own
// cube definition: 54-letter Kociemba facelet order U,R,F,D,L,B, 18 moves).
// Node 22, plain JavaScript (erasable-syntax file). Deterministic: the search
// is budgeted by node count, never by the clock; no Date, no Math.random,
// no network, no child processes. One run answers the whole set of 10.
//
// Layout of the solver:
//   * cubie model (cp/co/ep/eo) parsed from the facelet string;
//   * coordinates: twist (3^7), flip (2^11), E-slice combination (C(12,4)),
//     corner permutation (8!), UD-edge permutation (8!), E-slice permutation
//     (4!), corner parity;
//   * move tables generated at startup from the six basic face turns;
//   * four pruning tables generated at startup by BFS:
//       phase 1: (twist, slice), (flip, slice) — max is the bound;
//       phase 2: (corner perm, slice perm, parity), (UD edge perm, slice
//       perm, parity) — max is the bound;
//   * phase 1: depth-first search into the G1 subgroup (all corners/edges
//     oriented, E-slice edges in the E-slice); phase 2: depth-first search
//     with the ten G1 moves (U/D quarters and half turns of R/L/F/B) to
//     solved. Iterative deepening on the total length, bounded by node
//     budgets; every candidate solution is replayed on the cubie model
//     and only written out if it really solves the cube.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
const FACES = 'URFDLB';
// The six basic face turns (clockwise quarter turn, seen looking at the
// face), as cubie permutations and orientation changes. Positions:
// corners URF=0 UFL=1 ULB=2 UBR=3 DFR=4 DLF=5 DBL=6 DRB=7;
// edges UR=0 UF=1 UL=2 UB=3 DR=4 DF=5 DL=6 DB=7 FR=8 FL=9 BL=10 BR=11.
// new cp[to] = old cp[B.cp[to]]; new co[to] = (old co[B.cp[to]] + B.co[to]) % 3
// (same shape for edges, mod 2).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Facelet indices (0-based) of each corner / edge position, in Kociemba order.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);
// Move numbers: face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U,R,F,D,L,B
// Phase-2 moves: U,U2,U',D,D2,D',R2,L2,F2,B2 (the ten moves staying in G1).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE = P2.map((m) => (m / 3) | 0);
const P2_PARITY = [1, 0, 1, 1, 0, 1, 0, 0, 0, 0]; // U/D quarter turns flip corner parity

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply move m to cubie arrays in place (arrays are replaced, not mutated).
function applyMove(c, m) {
  const f = (m / 3) | 0, times = (m % 3) + 1, B = BASIC[f];
  for (let k = 0; k < times; k++) {
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let to = 0; to < 8; to++) { const from = B.cp[to]; ncp[to] = c.cp[from]; nco[to] = (c.co[from] + B.co[to]) % 3; }
    for (let to = 0; to < 12; to++) { const from = B.ep[to]; nep[to] = c.ep[from]; neo[to] = (c.eo[from] + B.eo[to]) % 2; }
    c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
  }
  return c;
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C = []; // binomials C[n][k], n<=12, k<=4
for (let n = 0; n <= 12; n++) {
  C.push([1]);
  for (let k = 1; k <= 4; k++) C[n].push(k > n ? 0 : (C[n - 1][k - 1] ?? 0) + (C[n - 1][k] ?? 0));
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let t = 0;
  for (let i = 0; i < 11; i++) t = t * 2 + eo[i];
  return t;
}
// E-slice combination: sorted positions p0<p1<p2<p3 of the E-slice cubies
// (ep values 8..11); index = C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4). Solved = 494.
function sliceOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return C[p[0]][1] + C[p[1]][2] + C[p[2]][3] + C[p[3]][4];
}
function decodeSlice(s) {
  const p = [0, 0, 0, 0];
  let rem = s;
  for (let k = 3; k >= 0; k--) {
    let q = k;
    while (C[q + 1][k + 1] <= rem) q++;
    p[k] = q;
    rem -= C[q][k + 1];
  }
  return p;
}
function permCode(a, n) {
  let code = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) smaller++;
    code += smaller * FACT[n - 1 - i];
  }
  return code;
}
function decodePerm(code, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (code / f) | 0;
    code -= q * f;
    out[i] = avail[q];
    avail.splice(q, 1);
  }
  return out;
}
function cornPermOf(cp) { return permCode(cp, 8); }
function edgeUDOf(ep) { return permCode(ep.slice(0, 8), 8); } // valid only in G1
function slicePermOf(ep) { return permCode(ep.slice(8).map((v) => v - 8), 4); } // valid only in G1
function parityOf(cp) {
  let inv = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (cp[j] < cp[i]) inv++;
  return inv & 1;
}

// ---------------------------------------------------------------- move tables
let twistMove, flipMove, sliceMove; // [coord*18 + m]
let cornMove2, edgeMove2; // phase-2 only: [mi*40320 + coord]
let slicePermMove2; // [mi*24 + coord]
let prunTS, prunFS, prunCSP, prunESP; // pruning tables (Uint8)

function buildMoveTables() {
  twistMove = new Uint16Array(2187 * 18);
  {
    const co = new Array(8);
    for (let t = 0; t < 2187; t++) {
      let x = t, s = 0;
      for (let i = 6; i >= 0; i--) { co[i] = x % 3; s += co[i]; x = (x / 3) | 0; }
      co[7] = (3 - (s % 3)) % 3;
      for (let m = 0; m < 18; m++) {
        const f = (m / 3) | 0, times = (m % 3) + 1, B = BASIC[f];
        let a = co;
        for (let k = 0; k < times; k++) {
          const n = new Array(8);
          for (let to = 0; to < 8; to++) n[to] = (a[B.cp[to]] + B.co[to]) % 3;
          a = n;
        }
        let nt = 0;
        for (let i = 0; i < 7; i++) nt = nt * 3 + a[i];
        twistMove[t * 18 + m] = nt;
      }
    }
  }
  flipMove = new Uint16Array(2048 * 18);
  {
    const eo = new Array(12);
    for (let t = 0; t < 2048; t++) {
      let x = t, s = 0;
      for (let i = 10; i >= 0; i--) { eo[i] = x & 1; s += eo[i]; x >>= 1; }
      eo[11] = s & 1;
      for (let m = 0; m < 18; m++) {
        const f = (m / 3) | 0, times = (m % 3) + 1, B = BASIC[f];
        let a = eo;
        for (let k = 0; k < times; k++) {
          const n = new Array(12);
          for (let to = 0; to < 12; to++) n[to] = (a[B.ep[to]] + B.eo[to]) % 2;
          a = n;
        }
        let nt = 0;
        for (let i = 0; i < 11; i++) nt = nt * 2 + a[i];
        flipMove[t * 18 + m] = nt;
      }
    }
  }
  sliceMove = new Uint16Array(495 * 18);
  {
    for (let s = 0; s < 495; s++) {
      const pos = decodeSlice(s);
      for (let m = 0; m < 18; m++) {
        const f = (m / 3) | 0, times = (m % 3) + 1, B = BASIC[f];
        let set = pos;
        for (let k = 0; k < times; k++) {
          const ns = [];
          for (let to = 0; to < 12; to++) if (set.includes(B.ep[to])) ns.push(to);
          set = ns;
        }
        sliceMove[s * 18 + m] = C[set[0]][1] + C[set[1]][2] + C[set[2]][3] + C[set[3]][4];
      }
    }
  }
  cornMove2 = new Uint16Array(40320 * 10);
  edgeMove2 = new Uint16Array(40320 * 10);
  slicePermMove2 = new Uint8Array(24 * 10);
  {
    const cp = new Array(8), ep8 = new Array(8), sp = new Array(4);
    for (let p = 0; p < 40320; p++) {
      decodePerm(p, 8, cp);
      for (let mi = 0; mi < 10; mi++) {
        const m = P2[mi], f = (m / 3) | 0, times = (m % 3) + 1, B = BASIC[f];
        let a = cp;
        for (let k = 0; k < times; k++) {
          const n = new Array(8);
          for (let to = 0; to < 8; to++) n[to] = a[B.cp[to]];
          a = n;
        }
        cornMove2[mi * 40320 + p] = permCode(a, 8);
      }
      // UD-edge permutation: a quarter turn moves cubies between the UD and
      // E-slice sets, so apply the move to the full 12-edge permutation
      // (E-slice cubies embedded in place) and read back positions 0..7.
      const full = new Array(12);
      for (let i = 0; i < 8; i++) full[i] = cp[i];
      for (let i = 8; i < 12; i++) full[i] = i;
      for (let mi = 0; mi < 10; mi++) {
        const m = P2[mi], f = (m / 3) | 0, times = (m % 3) + 1, B = BASIC[f];
        let a = full;
        for (let k = 0; k < times; k++) {
          const n = new Array(12);
          for (let to = 0; to < 12; to++) n[to] = a[B.ep[to]];
          a = n;
        }
        edgeMove2[mi * 40320 + p] = permCode(a.slice(0, 8), 8);
      }
    }
    for (let p = 0; p < 24; p++) {
      decodePerm(p, 4, sp);
      const full = new Array(12);
      for (let i = 0; i < 8; i++) full[i] = i;
      for (let i = 0; i < 4; i++) full[8 + i] = 8 + sp[i];
      for (let mi = 0; mi < 10; mi++) {
        const m = P2[mi], f = (m / 3) | 0, times = (m % 3) + 1, B = BASIC[f];
        let a = full;
        for (let k = 0; k < times; k++) {
          const n = new Array(12);
          for (let to = 0; to < 12; to++) n[to] = a[B.ep[to]];
          a = n;
        }
        slicePermMove2[mi * 24 + p] = permCode(a.slice(8).map((v) => v - 8), 4);
      }
    }
  }
}

// BFS over a coordinate product; returns a Uint8Array of depths (255 = unseen).
// decode(idx) -> [a, b, ...]; step(state, m) -> neighbour index or -1.
function bfs(size, start, decode, step, moveCount) {
  const prun = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  prun[start] = 0;
  queue[tail++] = start;
  const st = [0, 0, 0];
  while (head < tail) {
    const idx = queue[head++];
    const d = prun[idx];
    decode(idx, st);
    for (let m = 0; m < moveCount; m++) {
      const nb = step(st, m);
      if (nb >= 0 && prun[nb] === 255) {
        prun[nb] = d + 1;
        queue[tail++] = nb;
      }
    }
  }
  return prun;
}

function buildPruningTables() {
  // Phase 1: (twist, slice): index twist*495 + slice; solved (0, 494).
  prunTS = bfs(2187 * 495, 494,
    (idx, st) => { st[0] = (idx / 495) | 0; st[1] = idx % 495; },
    (st, m) => twistMove[st[0] * 18 + m] * 495 + sliceMove[st[1] * 18 + m], 18);
  // Phase 1: (flip, slice): index flip*495 + slice; solved (0, 494).
  prunFS = bfs(2048 * 495, 494,
    (idx, st) => { st[0] = (idx / 495) | 0; st[1] = idx % 495; },
    (st, m) => flipMove[st[0] * 18 + m] * 495 + sliceMove[st[1] * 18 + m], 18);
  // Phase 2: (slicePerm, corner perm, parity): index (slice*40320 + corn)*2 + parity.
  prunCSP = bfs(24 * 40320 * 2, 0,
    (idx, st) => { const q = (idx / 2) | 0; st[0] = (q / 40320) | 0; st[1] = q % 40320; st[2] = idx & 1; },
    (st, mi) => (slicePermMove2[mi * 24 + st[0]] * 40320 + cornMove2[mi * 40320 + st[1]]) * 2 + (st[2] ^ P2_PARITY[mi]), 10);
  // Phase 2: (slicePerm, UD edge perm, parity).
  prunESP = bfs(24 * 40320 * 2, 0,
    (idx, st) => { const q = (idx / 2) | 0; st[0] = (q / 40320) | 0; st[1] = q % 40320; st[2] = idx & 1; },
    (st, mi) => (slicePermMove2[mi * 24 + st[0]] * 40320 + edgeMove2[mi * 40320 + st[1]]) * 2 + (st[2] ^ P2_PARITY[mi]), 10);
}

// ---------------------------------------------------------------- search
let nodes = 0; // work counter (deterministic budget, never the clock)
let nodeLimit = 0;
let p2Limit = 0; // per-endpoint phase-2 node cap (absolute node count)
let aborted = false;
// Nodes allowed for one phase-2 attempt from a single phase-1 endpoint:
// a bad endpoint can burn a huge tree proving it has no short phase 2, so
// abandon it cheaply and try the next endpoint instead.
const P2_CAP = 50000;
const seq1 = new Int8Array(13); // phase-1 moves of the current endpoint
const seq2 = new Int8Array(19); // phase-2 moves of the found solution
let foundD2 = 0;
let startCube = null; // {cp, co, ep, eo} of the instance being solved

function dfs2(corn, edge, sl, par, depth, maxD, prevFace) {
  if (++nodes > nodeLimit) { aborted = true; return -1; }
  if (nodes > p2Limit) return -2; // this endpoint is too expensive: try another
  const h1 = prunCSP[(sl * 40320 + corn) * 2 + par];
  const h2 = prunESP[(sl * 40320 + edge) * 2 + par];
  const h = h1 > h2 ? h1 : h2;
  if (depth + h > maxD) return 0;
  if (h === 0) { foundD2 = depth; return 1; }
  for (let mi = 0; mi < 10; mi++) {
    const f = P2_FACE[mi];
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    seq2[depth] = P2[mi];
    const r = dfs2(cornMove2[mi * 40320 + corn], edgeMove2[mi * 40320 + edge],
      slicePermMove2[mi * 24 + sl], par ^ P2_PARITY[mi], depth + 1, maxD, f);
    if (r !== 0) return r;
  }
  return 0;
}

// Run phase 2 from the phase-1 endpoint recorded in seq1[0..d1). Returns
// 1 with seq2[0..foundD2) on success, 0 on failure, -1 on budget abort,
// -2 when this endpoint alone exceeded its phase-2 node cap.
function runPhase2(d1, maxD2) {
  const c = { cp: startCube.cp.slice(), co: startCube.co.slice(), ep: startCube.ep.slice(), eo: startCube.eo.slice() };
  for (let i = 0; i < d1; i++) applyMove(c, seq1[i]);
  p2Limit = nodes + P2_CAP;
  return dfs2(cornPermOf(c.cp), edgeUDOf(c.ep), slicePermOf(c.ep), parityOf(c.cp), 0, maxD2, -1);
}

function dfs1(tw, fl, sl, depth, maxD, totalLimit, prevFace) {
  if (++nodes > nodeLimit) { aborted = true; return -1; }
  const h1 = prunTS[tw * 495 + sl];
  const h2 = prunFS[fl * 495 + sl];
  const h = h1 > h2 ? h1 : h2;
  if (depth + h > maxD) return 0;
  if (h === 0) {
    if (depth !== maxD) return 0;
    const r = runPhase2(depth, totalLimit - depth);
    if (r === 1 || r === -1) return r;
    return 0; // phase 2 failed, or this endpoint was too expensive: next one
  }
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    seq1[depth] = m;
    const r = dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
      depth + 1, maxD, totalLimit, f);
    if (r !== 0) return r;
  }
  return 0;
}

// Find a solution of total length <= totalLimit, or null. Budget is an
// absolute node counter value (nodes is global and only grows).
function findSolution(totalLimit, limit) {
  nodeLimit = limit;
  aborted = false;
  const tw = twistOf(startCube.co), fl = flipOf(startCube.eo), sl = sliceOf(startCube.ep);
  const maxD1 = Math.min(12, totalLimit);
  for (let d1 = 0; d1 <= maxD1; d1++) {
    const r = dfs1(tw, fl, sl, 0, d1, totalLimit, -1);
    if (r === 1) {
      const moves = [];
      for (let i = 0; i < d1; i++) moves.push(seq1[i]);
      for (let i = 0; i < foundD2; i++) moves.push(seq2[i]);
      return moves;
    }
    if (r === -1) return null; // budget exhausted
  }
  return null; // exhaustive: no solution of length <= totalLimit exists
}

// Solve one cube. Budgets are node counts (deterministic across runs).
function solveCube(cube) {
  startCube = cube;
  const before = nodes;
  let best = findSolution(22, before + 2000000);
  if (!best) {
    for (const t of [24, 26, 28, 30]) {
      best = findSolution(t, nodes + 3000000);
      if (best) break;
    }
  }
  if (!best) return null;
  // Improve: try shorter totals while the per-instance budget lasts.
  const instanceCap = before + 35000000;
  let target = best.length - 1;
  while (target >= 18 && nodes < instanceCap) {
    const sol = findSolution(target, Math.min(nodes + 40000000, instanceCap));
    if (sol) {
      best = sol;
      target = best.length - 1;
    } else {
      break; // budget out, or provably nothing shorter at this target
    }
  }
  return best;
}

// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  let text = '\n';
  if (cube) {
    const moves = solveCube(cube);
    if (moves) {
      // Verify by replaying on the cubie model before writing anything out.
      const check = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
      for (const m of moves) applyMove(check, m);
      if (isSolved(check)) text = moves.map((m) => MOVE_NAME[m]).join(' ') + '\n';
    }
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}
