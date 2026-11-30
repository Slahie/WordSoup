import type { Pt } from '../../game/input';

// Cursor motion: human-like, smooth and continuous. Point-to-point moves use
// the minimum-jerk profile (the classic model of human reaching movements);
// drags follow a centripetal Catmull-Rom curve through the letters with a
// speed dip at each letter, so the path reads clearly on video.

/** Minimum-jerk position profile, 0..1 → 0..1 (zero velocity and acceleration at both ends). */
export function minJerk(s: number): number {
  if (s <= 0) return 0;
  if (s >= 1) return 1;
  return s * s * s * (10 + s * (-15 + 6 * s));
}

/**
 * Monotone Hermite easing with end slopes m0, m1 (1 = average speed). Values ≤ 3 stay monotone.
 */
export function hermite(s: number, m0: number, m1: number): number {
  if (s <= 0) return 0;
  if (s >= 1) return 1;
  const s2 = s * s, s3 = s2 * s;
  return (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) + (s3 - s2) * m1;
}

function catmull(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  // Centripetal parameterisation (alpha = 0.5): no cusps or self-intersections.
  const d01 = Math.max(1e-4, Math.sqrt(Math.hypot(p1.x - p0.x, p1.y - p0.y)));
  const d12 = Math.max(1e-4, Math.sqrt(Math.hypot(p2.x - p1.x, p2.y - p1.y)));
  const d23 = Math.max(1e-4, Math.sqrt(Math.hypot(p3.x - p2.x, p3.y - p2.y)));
  const t0 = 0, t1 = d01, t2 = t1 + d12, t3 = t2 + d23;
  const u = t1 + (t2 - t1) * t;
  const lerp = (a: Pt, b: Pt, ta: number, tb: number): Pt => {
    const k = (u - ta) / (tb - ta);
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  };
  const a1 = lerp(p0, p1, t0, t1), a2 = lerp(p1, p2, t1, t2), a3 = lerp(p2, p3, t2, t3);
  const b1 = lerp(a1, a2, t0, t2), b2 = lerp(a2, a3, t1, t3);
  return lerp(b1, b2, t1, t2);
}

/**
 * A sampled curve through `pts` (≥ 2), with optional outside tangent points.
 * tension 1 = full Catmull-Rom, 0 = straight segments.
 */
export class CurvePath {
  readonly pts: Pt[] = [];
  private cum: number[] = [0];

  constructor(ctrl: Pt[], before: Pt | null, after: Pt | null, tension: number, perPiece = 14) {
    const n = ctrl.length;
    const ext = (a: Pt, b: Pt): Pt => ({ x: 2 * a.x - b.x, y: 2 * a.y - b.y });
    const P = [before ?? ext(ctrl[0], ctrl[1]), ...ctrl, after ?? ext(ctrl[n - 1], ctrl[n - 2])];
    this.pts.push({ ...ctrl[0] });
    for (let i = 1; i < n; i++) {
      const p0 = P[i - 1], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2];
      for (let k = 1; k <= perPiece; k++) {
        const t = k / perPiece;
        const c = catmull(p0, p1, p2, p3, t);
        const l = { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
        this.pts.push({ x: l.x + (c.x - l.x) * tension, y: l.y + (c.y - l.y) * tension });
      }
    }
    for (let i = 1; i < this.pts.length; i++) {
      const a = this.pts[i - 1], b = this.pts[i];
      this.cum.push(this.cum[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
    }
  }

  get length(): number {
    return this.cum[this.cum.length - 1];
  }

  /** Point at fraction u (0..1) of the arc length. */
  at(u: number): Pt {
    const target = Math.min(1, Math.max(0, u)) * this.length;
    let lo = 0, hi = this.cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] < target) lo = mid;
      else hi = mid;
    }
    const seg = this.cum[hi] - this.cum[lo];
    const k = seg > 1e-9 ? (target - this.cum[lo]) / seg : 0;
    const a = this.pts[lo], b = this.pts[hi];
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  }

  /** The sampled points from fraction u to the end (for clearance checks). */
  from(u: number): Pt[] {
    const target = Math.min(1, Math.max(0, u)) * this.length;
    const out = [this.at(u)];
    for (let i = 0; i < this.pts.length; i++) if (this.cum[i] > target) out.push(this.pts[i]);
    return out;
  }
}
