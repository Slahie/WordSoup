import { dexp, dsin } from './dmath';
import { Noise3 } from './noise';
import { Rng } from './rng';
import { CONTAIN_RADIUS, FLOW, smoothstep } from './rules';

interface Eddy {
  fx: number; fy: number; px: number; py: number; // wandering centre (Lissajous)
  fs: number; ps: number; sign: number; // strength oscillation and spin direction
  orbit: number;
}

/**
 * Spatial flow field for the broth: a slow circular current, wandering eddies,
 * curl-noise turbulence and a weak convergent component that makes letters
 * gather in loose groups that later break apart. Position- and time-dependent,
 * so no two letters are pushed the same way.
 */
export class FlowField {
  /** Phase motion multiplier (SIMMER 1.0 -> ROLLING BOIL 1.6), set by the session. */
  motion = 1;
  private noise: Noise3;
  private noise2: Noise3;
  private eddies: Eddy[] = [];
  private swirlPhase: number;
  /** Time-only terms, shared by every letter sampled in one physics step. */
  private cachedT = NaN;
  private swirl = 0;
  private eddyState = new Float64Array(9); // cx, cy, G per eddy

  constructor(seed: number) {
    const rng = new Rng(seed);
    this.noise = new Noise3(Math.floor(rng.next() * 2 ** 31));
    this.noise2 = new Noise3(Math.floor(rng.next() * 2 ** 31));
    this.swirlPhase = rng.range(0, Math.PI * 2);
    for (let i = 0; i < 3; i++) {
      this.eddies.push({
        fx: rng.range(0.035, 0.07), fy: rng.range(0.035, 0.07),
        px: rng.range(0, 6.28), py: rng.range(0, 6.28),
        fs: rng.range(0.05, 0.11), ps: rng.range(0, 6.28),
        sign: i % 2 === 0 ? 1 : -1,
        orbit: rng.range(0.32, 0.55),
      });
    }
  }

  private updateTimeTerms(t: number): void {
    const R = CONTAIN_RADIUS;
    this.cachedT = t;
    this.swirl = FLOW.swirl * (0.8 + 0.3 * dsin(t * 0.031 + this.swirlPhase));
    const es = this.eddyState;
    for (let i = 0; i < 3; i++) {
      const e = this.eddies[i];
      es[i * 3] = R * e.orbit * dsin(t * e.fx + e.px);
      es[i * 3 + 1] = R * e.orbit * dsin(t * e.fy + e.py);
      es[i * 3 + 2] = FLOW.eddy * e.sign * (0.55 + 0.45 * dsin(t * e.fs + e.ps));
    }
  }

  /** Writes [ux, uy, vorticity] at (x, y) relative to the bowl centre, at sim time t. */
  sample(x: number, y: number, t: number, out: Float64Array): void {
    const R = CONTAIN_RADIUS;
    const d = Math.sqrt(x * x + y * y);
    const s = d / R;
    let ux = 0, uy = 0, om = 0;

    // 1. Slow circular current (zero at centre and wall, breathing in strength).
    if (t !== this.cachedT) this.updateTimeTerms(t);
    const swirl = this.swirl;
    if (d > 1e-4) {
      const prof = 2.6 * s * (1 - s * s);
      ux += (-y / d) * swirl * prof;
      uy += (x / d) * swirl * prof;
    }
    om += (swirl * 2.6 * (2 - 4 * s * s)) / R;

    // 2. Wandering eddies.
    const a = FLOW.eddyRadius;
    const es = this.eddyState;
    for (let i = 0; i < 9; i += 3) {
      const cx = es[i], cy = es[i + 1], G = es[i + 2];
      const dx = x - cx, dy = y - cy;
      const q = (dx * dx + dy * dy) / (a * a);
      const g = dexp(-q);
      ux += (-dy * G * g) / a;
      uy += (dx * G * g) / a;
      om += (G / a) * 2 * (1 - q) * g;
    }

    // 3. Divergence-free turbulence (curl of a smooth noise potential).
    const f = FLOW.turbulenceFreq, tz = t * FLOW.turbulenceSpeed, eps = 1.5;
    const n = this.noise;
    const dpdy = (n.noise(x * f, (y + eps) * f, tz) - n.noise(x * f, (y - eps) * f, tz)) / (2 * eps * f);
    const dpdx = (n.noise((x + eps) * f, y * f, tz) - n.noise((x - eps) * f, y * f, tz)) / (2 * eps * f);
    ux += FLOW.turbulence * dpdy;
    uy -= FLOW.turbulence * dpdx;

    // 4. Weak convergent drift toward slowly moving low spots: loose clusters form and dissolve.
    const g2 = FLOW.convergenceFreq, tz2 = t * 0.05 + 17.3;
    const m2 = this.noise2;
    const qx = (m2.noise((x + eps) * g2, y * g2, tz2) - m2.noise((x - eps) * g2, y * g2, tz2)) / (2 * eps * g2);
    const qy = (m2.noise(x * g2, (y + eps) * g2, tz2) - m2.noise(x * g2, (y - eps) * g2, tz2)) / (2 * eps * g2);
    ux -= FLOW.convergence * qx;
    uy -= FLOW.convergence * qy;

    // The heat (phase multiplier) energises the currents above...
    const m = this.motion;
    ux *= m;
    uy *= m;
    om *= m;

    // 5. ...but not the rim/centre shaping, which only keeps the soup evenly mixed.
    if (d > 0.5) {
      const rx = x / d, ry = y / d;
      const ur = ux * rx + uy * ry;
      const wall = smoothstep(FLOW.wallZone, 1.0, s);
      let urNew = ur > 0 ? ur * (1 - wall) : ur;
      urNew -= FLOW.wallPush * wall;
      // Faster swirling flings letters outward (∝ speed²); a broad inward pull cancels it.
      urNew -= FLOW.centerPull * m * m * s * (1 - smoothstep(0.5, 0.85, s));
      ux += (urNew - ur) * rx;
      uy += (urNew - ur) * ry;
    }

    out[0] = ux;
    out[1] = uy;
    out[2] = om;
  }
}
