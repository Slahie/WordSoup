import { DRAG_CORE, type Pt } from '../../game/input';
import { CONTAIN_RADIUS, LETTER_RADIUS } from '../../game/rules';

/** A dragging mouse pointer selects any unselected letter whose centre comes within this distance. */
export const CORE = LETTER_RADIUS * DRAG_CORE.mouse;
/** Clearance kept from letters we must not touch, when choosing words (letters will drift before we get there). */
export const PLAN_CLEARANCE = CORE + 1.8;
/** Clearance enforced on the live path while dragging. */
export const LIVE_CLEARANCE = CORE + 0.75;
/** The previous letter arms an undo inside CORE; give it a wider berth. */
export const BACKTRACK_CLEARANCE = CORE * 1.15 + 0.9;
/** Clearance for a winding route between the letters (message words, which must be spelled whatever the layout). */
export const ROUTE_CLEARANCE = CORE + 1.0;
/** Where the cursor may travel (inside the broth). */
export const PATH_LIMIT = CONTAIN_RADIUS - 1.5;

export interface Disc {
  id: number;
  x: number;
  y: number;
}

const CELL = 12;
const OFF = 84; // grid covers [-OFF, OFF)
const G = Math.ceil((2 * OFF) / CELL);

/** Uniform grid over letter centres for fast "does this segment pass near a letter?" queries. */
export class Obstacles {
  private head = new Int32Array(G * G).fill(-1);
  private next: Int32Array;
  readonly discs: Disc[];

  constructor(discs: Disc[]) {
    this.discs = discs;
    this.next = new Int32Array(discs.length);
    discs.forEach((d, i) => {
      const c = cellOf(d.x, d.y);
      this.next[i] = this.head[c];
      this.head[c] = i;
    });
  }

  /**
   * Smallest distance from segment a→b to any disc centre not skipped, capped at `limit`
   * (returns early once below `limit`). skip(id) returns the clearance to require for that id
   * (0 = ignore the disc, undefined = use the default r).
   */
  segmentClear(a: Pt, b: Pt, r: number, skip?: (id: number) => number | undefined): boolean {
    const minX = Math.min(a.x, b.x) - r - 2, maxX = Math.max(a.x, b.x) + r + 2;
    const minY = Math.min(a.y, b.y) - r - 2, maxY = Math.max(a.y, b.y) + r + 2;
    const cx0 = clampCell(minX), cx1 = clampCell(maxX), cy0 = clampCell(minY), cy1 = clampCell(maxY);
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++)
        for (let i = this.head[cy * G + cx]; i !== -1; i = this.next[i]) {
          const d = this.discs[i];
          const need = skip ? skip(d.id) ?? r : r;
          if (need <= 0) continue;
          if (distToSegment(d.x, d.y, a, b) < need) return false;
        }
    return true;
  }

  /** Clearance check for a sampled polyline. */
  polylineClear(pts: Pt[], r: number, skip?: (id: number) => number | undefined): boolean {
    for (let i = 1; i < pts.length; i++) if (!this.segmentClear(pts[i - 1], pts[i], r, skip)) return false;
    return true;
  }

  /**
   * A single waypoint w so that a→w→b stays clear, preferring short detours. Null when none works.
   */
  detour(a: Pt, b: Pt, r: number, skip?: (id: number) => number | undefined): Pt | null {
    const dx = b.x - a.x, dy = b.y - a.y;
    const L = Math.hypot(dx, dy);
    if (L < 1e-3) return null;
    const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    let best: Pt | null = null, bestLen = Infinity;
    for (const f of [0.5, 0.33, 0.67, 0.2, 0.8]) {
      for (const o of [4.5, -4.5, 7.5, -7.5, 11, -11, 15, -15, 20, -20]) {
        const w = { x: a.x + dx * f + nx * o, y: a.y + dy * f + ny * o };
        if (Math.hypot(w.x, w.y) > PATH_LIMIT) continue;
        const len = Math.hypot(w.x - a.x, w.y - a.y) + Math.hypot(b.x - w.x, b.y - w.y);
        if (len >= bestLen) continue;
        if (this.segmentClear(a, w, r, skip) && this.segmentClear(w, b, r, skip)) {
          best = w;
          bestLen = len;
        }
      }
      if (best) break; // the first (most central) station that works is good enough
    }
    return best;
  }
}

// Route search grid: 1 px cells over the bowl.
const RN = 148, RO = 74;
const blocked = new Uint8Array(RN * RN);
/** Cells outside the broth. */
const outside = new Uint8Array(RN * RN);
for (let y = 0; y < RN; y++) for (let x = 0; x < RN; x++) if (Math.hypot(x - RO, y - RO) > CONTAIN_RADIUS - 1.5) outside[y * RN + x] = 1;
const gCost = new Float32Array(RN * RN);
const fCost = new Float32Array(RN * RN);
const cameFrom = new Int32Array(RN * RN);
const closed = new Uint8Array(RN * RN);
const NEIGHBOURS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

/**
 * Waypoints of a path a→…→b that keeps `r` clear of every disc not skipped, winding through the gaps
 * (A* on a 1 px grid, then straightened). Null when there is no way. Try a straight line or a single
 * detour first: this is the slow, thorough search.
 */
export function route(obs: Obstacles, a: Pt, b: Pt, r: number, skip?: (id: number) => number | undefined): Pt[] | null {
  // Cells whose centre is too close to a letter are walls; the margin covers the grid's coarseness.
  const MARGIN = 0.75;
  blocked.set(outside);
  for (const d of obs.discs) {
    const need = (skip ? skip(d.id) ?? r : r);
    if (need <= 0) continue;
    const R = need + MARGIN, cx = d.x + RO, cy = d.y + RO;
    for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(RN - 1, Math.ceil(cy + R)); y++)
      for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(RN - 1, Math.ceil(cx + R)); x++)
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) < R * R) blocked[y * RN + x] = 1;
  }
  const cell = (p: Pt) => Math.min(RN - 1, Math.max(0, Math.round(p.y + RO))) * RN + Math.min(RN - 1, Math.max(0, Math.round(p.x + RO)));
  const start = cell(a), goal = cell(b);
  // The ends are where the cursor already is and where it must arrive: open a little room around each.
  for (const c of [start, goal]) {
    const x0 = c % RN, y0 = (c - x0) / RN;
    for (let y = Math.max(0, y0 - 1); y <= Math.min(RN - 1, y0 + 1); y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(RN - 1, x0 + 1); x++) blocked[y * RN + x] = 0;
  }
  gCost.fill(Infinity);
  closed.fill(0);
  const gx = goal % RN, gy = (goal - gx) / RN;
  const h = (c: number) => {
    const dx = Math.abs((c % RN) - gx), dy = Math.abs(Math.floor(c / RN) - gy);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  const heap: number[] = [start];
  gCost[start] = 0;
  fCost[start] = h(start);
  cameFrom[start] = -1;
  const less = (i: number, j: number) => fCost[heap[i]] < fCost[heap[j]];
  const swap = (i: number, j: number) => { const t = heap[i]; heap[i] = heap[j]; heap[j] = t; };
  let found = false;
  while (heap.length) {
    const cur = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, rr = l + 1;
        let m = i;
        if (l < heap.length && less(l, m)) m = l;
        if (rr < heap.length && less(rr, m)) m = rr;
        if (m === i) break;
        swap(i, m);
        i = m;
      }
    }
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === goal) {
      found = true;
      break;
    }
    const x0 = cur % RN, y0 = (cur - x0) / RN;
    for (const [dx, dy, w] of NEIGHBOURS) {
      const x = x0 + dx, y = y0 + dy;
      if (x < 0 || y < 0 || x >= RN || y >= RN) continue;
      const n = y * RN + x;
      if (blocked[n] || closed[n]) continue;
      // No squeezing diagonally between two walls.
      if (dx && dy && (blocked[y0 * RN + x] || blocked[y * RN + x0])) continue;
      const g = gCost[cur] + w;
      if (g >= gCost[n]) continue;
      gCost[n] = g;
      cameFrom[n] = cur;
      fCost[n] = g + h(n);
      heap.push(n);
      for (let i = heap.length - 1; i > 0;) {
        const p = (i - 1) >> 1;
        if (!less(i, p)) break;
        swap(i, p);
        i = p;
      }
    }
  }
  if (!found) return null;
  const cells: Pt[] = [];
  for (let c = goal; c !== -1; c = cameFrom[c]) cells.push({ x: (c % RN) - RO, y: Math.floor(c / RN) - RO });
  cells.reverse();
  cells[0] = a;
  cells[cells.length - 1] = b;
  // Straighten: from each point, jump to the farthest later point with a clear line.
  const out: Pt[] = [];
  for (let i = 0; i < cells.length - 1;) {
    let lo = i + 1, hi = cells.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (obs.segmentClear(cells[i], cells[mid], r, skip)) lo = mid;
      else hi = mid - 1;
    }
    if (lo < cells.length - 1) out.push(cells[lo]);
    i = lo;
  }
  return out;
}

function cellOf(x: number, y: number): number {
  return clampCell(y) * G + clampCell(x);
}
function clampCell(v: number): number {
  return Math.min(G - 1, Math.max(0, Math.floor((v + OFF) / CELL)));
}

export function distToSegment(px: number, py: number, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t));
}

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
