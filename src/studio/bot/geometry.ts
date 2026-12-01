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
