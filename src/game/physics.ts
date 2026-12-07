import { datan2, dcos, dexp, dhypot, dsin } from './dmath';
import { FlowField } from './flow';
import type { Rng } from './rng';
import { CONTAIN_RADIUS, PHYSICS } from './rules';

/**
 * A floating pasta letter: an independent rigid body with a rounded (circular)
 * collision footprint, linear and angular momentum.
 */
export interface Body {
  id: number;
  ch: string;
  x: number; y: number; vx: number; vy: number;
  a: number; w: number; // angle (rad) and angular velocity (rad/s)
  px: number; py: number; pa: number; // pose at the previous step, for interpolation
  rx: number; ry: number; ra: number; // pose as last rendered (what the player sees, used for picking)
  r: number;
  invM: number; invI: number;
  born: number; // sim time of spawn (surfacing animation)
  shape: number; // per-letter phase for the off-centre collision torque
  gold?: boolean; // a golden letter: multiplies its word's points
}

interface Contact {
  a: Body;
  b: Body | null; // null = bowl wall
  nx: number; ny: number;
  bounce: number;
  jn: number; jt: number;
  massN: number; massT: number;
  leverA: number; leverB: number;
}

const GRID_CELL = 12;
const PAIR_MARGIN = 1.0;

/**
 * Custom 2D rigid-body world for the soup: sequential-impulse contact solver
 * with restitution and Coulomb friction, split position correction (no energy
 * injected when resolving overlap), circular containment, and fluid drag toward
 * a spatial flow field. No gravity: the bowl is seen from directly above.
 * Fixed timestep only: step(dt) is always called with PHYSICS.dt.
 */
export class World {
  bodies: Body[] = [];
  time = 0; // simulation seconds (runs at 10% during selection)
  stepCount = 0;
  readonly flow: FlowField;
  private nextId = 1;
  private tmp = new Float64Array(3);
  private contacts: Contact[] = [];
  private contactPool: Contact[] = [];
  private pairs = new Int32Array(1024);
  private pairCount = 0;
  private gridSize = Math.ceil((2 * (CONTAIN_RADIUS + GRID_CELL)) / GRID_CELL);
  private head = new Int32Array(this.gridSize * this.gridSize);
  private next = new Int32Array(256);

  constructor(flowSeed: number) {
    this.flow = new FlowField(flowSeed);
  }

  addBody(ch: string, x: number, y: number, vx: number, vy: number, a: number, r: number, shape: number): Body {
    const mass = 1;
    const inertia = 0.5 * mass * r * r;
    const b: Body = {
      id: this.nextId++, ch, x, y, vx, vy, a, w: 0,
      px: x, py: y, pa: a, rx: x, ry: y, ra: a,
      r, invM: 1 / mass, invI: 1 / inertia, born: this.time, shape,
    };
    this.bodies.push(b);
    return b;
  }

  removeIds(ids: Set<number>): Body[] {
    const removed: Body[] = [];
    this.bodies = this.bodies.filter((b) => {
      if (ids.has(b.id)) {
        removed.push(b);
        return false;
      }
      return true;
    });
    return removed;
  }

  byId(id: number): Body | undefined {
    return this.bodies.find((b) => b.id === id);
  }

  /** Gentle radial push, e.g. the splash of removed letters. */
  impulse(x: number, y: number, radius: number, strength: number): void {
    for (const b of this.bodies) {
      const dx = b.x - x, dy = b.y - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= radius || d < 1e-4) continue;
      const s = strength * (1 - d / radius);
      b.vx += (dx / d) * s;
      b.vy += (dy / d) * s;
    }
  }

  sampleFlow(x: number, y: number, out: Float64Array): void {
    this.flow.sample(x, y, this.time, out);
  }

  /**
   * Finds open water for a new letter, preferring the inner perimeter.
   * Never returns a point inside an existing collision body.
   */
  findOpenSpot(rng: Rng, r: number): { x: number; y: number } | null {
    const lim = CONTAIN_RADIUS - r;
    let best: { x: number; y: number } | null = null;
    let bestClear = -Infinity;
    for (let k = 0; k < 48; k++) {
      const ang = rng.next() * Math.PI * 2;
      const rad = k < 32 ? lim - rng.next() * 8 : Math.sqrt(rng.next()) * lim;
      const x = dcos(ang) * rad, y = dsin(ang) * rad;
      let clear = Infinity;
      for (const b of this.bodies) {
        const c = dhypot(b.x - x, b.y - y) - b.r - r;
        if (c < clear) clear = c;
      }
      if (clear > bestClear) {
        bestClear = clear;
        best = { x, y };
      }
    }
    return bestClear >= 0.6 ? best : null;
  }

  step(dt: number): void {
    const P = PHYSICS;
    const bodies = this.bodies;
    const out = this.tmp;
    const t = this.time;

    for (const b of bodies) {
      b.px = b.x; b.py = b.y; b.pa = b.a;
    }

    // Fluid: velocity relaxes toward the local current (drag), spin toward half the local vorticity.
    const fD = 1 - dexp(-P.fluidDrag * dt);
    const fA = 1 - dexp(-P.angularDrag * dt);
    for (const b of bodies) {
      this.flow.sample(b.x, b.y, t, out);
      b.vx += (out[0] - b.vx) * fD;
      b.vy += (out[1] - b.vy) * fD;
      b.w += (0.5 * out[2] - b.w) * fA - P.uprightStiffness * b.a * dt;
      if (b.w > P.maxAngularVelocity) b.w = P.maxAngularVelocity;
      else if (b.w < -P.maxAngularVelocity) b.w = -P.maxAngularVelocity;
    }

    // Integrate (semi-implicit Euler).
    for (const b of bodies) {
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.a += b.w * dt;
      if (b.a > P.maxAngle) {
        b.a = P.maxAngle;
        if (b.w > 0) b.w *= -0.3;
      } else if (b.a < -P.maxAngle) {
        b.a = -P.maxAngle;
        if (b.w < 0) b.w *= -0.3;
      }
    }

    this.buildPairs();
    this.buildContacts();

    for (let it = 0; it < P.velocityIterations; it++) {
      for (const c of this.contacts) this.solveContact(c);
    }

    for (let it = 0; it < P.positionIterations; it++) {
      this.correctPositions();
    }

    this.time += dt;
    this.stepCount++;
  }

  private buildPairs(): void {
    const bodies = this.bodies;
    const n = bodies.length;
    if (this.next.length < n) this.next = new Int32Array(n * 2);
    const G = this.gridSize;
    const off = CONTAIN_RADIUS + GRID_CELL;
    const head = this.head;
    head.fill(-1);
    const cellX = new Int32Array(n), cellY = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const b = bodies[i];
      const cx = Math.min(G - 1, Math.max(0, Math.floor((b.x + off) / GRID_CELL)));
      const cy = Math.min(G - 1, Math.max(0, Math.floor((b.y + off) / GRID_CELL)));
      cellX[i] = cx; cellY[i] = cy;
      const idx = cy * G + cx;
      this.next[i] = head[idx];
      head[idx] = i;
    }
    this.pairCount = 0;
    for (let i = 0; i < n; i++) {
      const bi = bodies[i];
      for (let gy = cellY[i] - 1; gy <= cellY[i] + 1; gy++) {
        if (gy < 0 || gy >= G) continue;
        for (let gx = cellX[i] - 1; gx <= cellX[i] + 1; gx++) {
          if (gx < 0 || gx >= G) continue;
          for (let j = head[gy * G + gx]; j !== -1; j = this.next[j]) {
            if (j <= i) continue;
            const bj = bodies[j];
            const dx = bj.x - bi.x, dy = bj.y - bi.y;
            const R = bi.r + bj.r + PAIR_MARGIN;
            if (dx * dx + dy * dy < R * R) {
              if (this.pairCount * 2 + 2 > this.pairs.length) {
                const grown = new Int32Array(this.pairs.length * 2);
                grown.set(this.pairs);
                this.pairs = grown;
              }
              // Order is deterministic: it depends only on body order and positions.
              this.pairs[this.pairCount * 2] = i;
              this.pairs[this.pairCount * 2 + 1] = j;
              this.pairCount++;
            }
          }
        }
      }
    }
  }

  private takeContact(): Contact {
    return this.contactPool.pop() ?? {
      a: null as unknown as Body, b: null, nx: 0, ny: 0, bounce: 0, jn: 0, jt: 0,
      massN: 0, massT: 0, leverA: 0, leverB: 0,
    };
  }

  private buildContacts(): void {
    const P = PHYSICS;
    for (const c of this.contacts) this.contactPool.push(c);
    this.contacts.length = 0;
    const bodies = this.bodies;

    for (let k = 0; k < this.pairCount; k++) {
      const a = bodies[this.pairs[k * 2]], b = bodies[this.pairs[k * 2 + 1]];
      const dx = b.x - a.x, dy = b.y - a.y;
      const R = a.r + b.r;
      const d2 = dx * dx + dy * dy;
      if (d2 >= R * R) continue;
      const d = Math.sqrt(d2);
      const nx = d > 1e-6 ? dx / d : 1, ny = d > 1e-6 ? dy / d : 0;
      const vn0 = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      const c = this.takeContact();
      c.a = a; c.b = b; c.nx = nx; c.ny = ny;
      c.bounce = vn0 < -P.restitutionThreshold ? -P.restitution * vn0 : 0;
      c.jn = 0; c.jt = 0;
      c.massN = 1 / (a.invM + b.invM);
      c.massT = 1 / (a.invM + b.invM + a.r * a.r * a.invI + b.r * b.r * b.invI);
      const th = datan2(ny, nx);
      c.leverA = a.r * P.shapeTorque * dsin(2 * (th - a.a) + a.shape);
      c.leverB = b.r * P.shapeTorque * dsin(2 * (th + Math.PI - b.a) + b.shape);
      this.contacts.push(c);
    }

    for (const a of bodies) {
      const d = Math.sqrt(a.x * a.x + a.y * a.y);
      const lim = CONTAIN_RADIUS - a.r;
      if (d <= lim || d < 1e-6) continue;
      const nx = a.x / d, ny = a.y / d;
      const vn0 = -(a.vx * nx + a.vy * ny);
      const c = this.takeContact();
      c.a = a; c.b = null; c.nx = nx; c.ny = ny;
      c.bounce = vn0 < -P.restitutionThreshold ? -P.restitution * vn0 : 0;
      c.jn = 0; c.jt = 0;
      c.massN = 1 / a.invM;
      c.massT = 1 / (a.invM + a.r * a.r * a.invI);
      c.leverA = a.r * P.shapeTorque * dsin(2 * (datan2(ny, nx) - a.a) + a.shape);
      c.leverB = 0;
      this.contacts.push(c);
    }
  }

  private solveContact(c: Contact): void {
    const a = c.a, b = c.b;
    const nx = c.nx, ny = c.ny, tx = -ny, ty = nx;
    const rax = nx * a.r, ray = ny * a.r;
    const rbx = b ? -nx * b.r : 0, rby = b ? -ny * b.r : 0;

    // Normal impulse (non-penetration + restitution), accumulated and clamped >= 0.
    let rvx = (b ? b.vx - b.w * rby : 0) - (a.vx - a.w * ray);
    let rvy = (b ? b.vy + b.w * rbx : 0) - (a.vy + a.w * rax);
    const vn = rvx * nx + rvy * ny;
    let dj = (c.bounce - vn) * c.massN;
    const jn = Math.max(c.jn + dj, 0);
    dj = jn - c.jn;
    c.jn = jn;
    if (dj !== 0) {
      const px = dj * nx, py = dj * ny;
      a.vx -= px * a.invM; a.vy -= py * a.invM;
      a.w -= dj * c.leverA * a.invI;
      if (b) {
        b.vx += px * b.invM; b.vy += py * b.invM;
        b.w += dj * c.leverB * b.invI;
      }
    }

    // Friction impulse (Coulomb), transfers spin between letters.
    rvx = (b ? b.vx - b.w * rby : 0) - (a.vx - a.w * ray);
    rvy = (b ? b.vy + b.w * rbx : 0) - (a.vy + a.w * rax);
    const vt = rvx * tx + rvy * ty;
    const mu = b ? PHYSICS.friction : PHYSICS.wallFriction;
    const maxF = mu * c.jn;
    let djt = -vt * c.massT;
    const jt = Math.min(maxF, Math.max(-maxF, c.jt + djt));
    djt = jt - c.jt;
    c.jt = jt;
    if (djt !== 0) {
      const px = djt * tx, py = djt * ty;
      a.vx -= px * a.invM; a.vy -= py * a.invM;
      a.w -= (rax * py - ray * px) * a.invI;
      if (b) {
        b.vx += px * b.invM; b.vy += py * b.invM;
        b.w += (rbx * py - rby * px) * b.invI;
      }
    }
  }

  /** Split position correction: removes overlap without adding velocity. */
  private correctPositions(): void {
    const P = PHYSICS;
    const bodies = this.bodies;
    for (let k = 0; k < this.pairCount; k++) {
      const a = bodies[this.pairs[k * 2]], b = bodies[this.pairs[k * 2 + 1]];
      const dx = b.x - a.x, dy = b.y - a.y;
      const R = a.r + b.r;
      const d2 = dx * dx + dy * dy;
      if (d2 >= R * R) continue;
      const d = Math.sqrt(d2);
      const pen = R - d;
      if (pen <= P.slop) continue;
      const nx = d > 1e-6 ? dx / d : 1, ny = d > 1e-6 ? dy / d : 0;
      const corr = Math.min((pen - P.slop) * P.correction, P.maxCorrection);
      const sum = a.invM + b.invM;
      const ka = (corr * a.invM) / sum, kb = (corr * b.invM) / sum;
      a.x -= nx * ka; a.y -= ny * ka;
      b.x += nx * kb; b.y += ny * kb;
    }
    for (const b of bodies) {
      const d = Math.sqrt(b.x * b.x + b.y * b.y);
      const lim = CONTAIN_RADIUS - b.r;
      if (d > lim) {
        b.x *= lim / d;
        b.y *= lim / d;
      }
    }
  }
}
