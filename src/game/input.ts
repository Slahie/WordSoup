import { dcos, dhypot } from './dmath';
import { LETTER_RADIUS } from './rules';
import type { Body } from './physics';
import type { GameSession } from './session';

// Hit radii, in letter radii. The press is generous; while dragging the pointer
// must pass close to a letter's centre, so sliding *between* two touching
// letters selects neither, and only one letter can be picked per probe.
export const PRESS_RADIUS = { mouse: 1.4, touch: 1.8 };
export const DRAG_CORE = { mouse: 0.78, touch: 0.95 };
const SWEEP_STEP = 0.75; // art px between probes along the pointer path
/** Resting on the previous letter this long (ms) commits an undo. */
export const BACKTRACK_REST_MS = 220;

export interface Pt {
  x: number;
  y: number;
}

/**
 * Word selection from a pointer path, in world coordinates. This is the single
 * source of truth for how a press-and-drag turns into a word: the touch/mouse
 * engine feeds it real pointer events, and anything else that plays the game
 * (the Soup Studio bot) must feed it a cursor path the same way, so it is held
 * to exactly the same hit-testing rules as a person.
 *
 * Times are milliseconds on any monotonic clock (performance.now() for people,
 * the virtual frame clock for the bot).
 */
export class SelectionInput {
  private active = false;
  private touch = false;
  private lastPt: Pt | null = null;
  private pointerWorld: Pt | null = null;
  private probePrev: Pt | null = null;
  private moveDir = { x: 0, y: 0 }; // smoothed pointer direction
  private lastMoveAt = 0; // time of the last real pointer movement
  private pendingBack: { prev: Body; entry: Pt; dir: Pt } | null = null;

  constructor(private session: GameSession) {}

  /** True between a press that hit a letter and the release. */
  get pressed(): boolean {
    return this.active;
  }

  /** Pointer position for the drag trail, or null when not dragging. */
  get trailPointer(): Pt | null {
    return this.session.selecting && this.active ? this.pointerWorld : null;
  }

  nearest(p: Pt, radius: number, exclude: Body[]): Body | null {
    let best: Body | null = null, bestD = radius;
    for (const b of this.session.world.bodies) {
      if (exclude.includes(b)) continue;
      const d = dhypot(b.rx - p.x, b.ry - p.y);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  }

  /** Press at p. Returns true when it landed on a letter and a selection began. */
  press(p: Pt, touch: boolean, now: number): boolean {
    if (this.active || !this.session.canSelect()) return false;
    const body = this.nearest(p, LETTER_RADIUS * (touch ? PRESS_RADIUS.touch : PRESS_RADIUS.mouse), []);
    if (!body) return false;
    this.active = true;
    this.touch = touch;
    this.lastPt = p;
    this.pointerWorld = p;
    this.probePrev = p;
    this.moveDir = { x: 0, y: 0 };
    this.pendingBack = null;
    this.lastMoveAt = now;
    this.session.begin(body);
    return true;
  }

  /** Pointer moved through `points` (coalesced samples, oldest first). */
  move(points: Pt[], now: number): void {
    if (!this.active || !this.session.selecting || !this.lastPt) return;
    for (const p of points) {
      if (dhypot(p.x - this.lastPt.x, p.y - this.lastPt.y) > 0.4) this.lastMoveAt = now;
      this.sweep(this.lastPt, p);
      this.lastPt = p;
    }
    this.pointerWorld = this.lastPt;
  }

  /** Per-frame upkeep: resting on the previous letter for a moment commits the undo. */
  tick(now: number): void {
    if (this.pendingBack && now - this.lastMoveAt > BACKTRACK_REST_MS) this.commitPendingBack();
  }

  /** Released: serve the word (a release on the previous letter undoes the last one first). */
  release(): void {
    if (!this.active) return;
    this.reset();
    this.commitPendingBack();
    this.session.submit();
  }

  /** The platform cancelled the gesture. */
  cancel(): void {
    if (!this.active) return;
    this.reset();
    this.pendingBack = null;
    this.session.cancel();
  }

  private reset(): void {
    this.active = false;
    this.lastPt = null;
    this.pointerWorld = null;
    this.probePrev = null;
  }

  /** Swept detection: probe along the whole path so fast drags never skip a letter. */
  private sweep(a: Pt, b: Pt): void {
    const len = dhypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(len / SWEEP_STEP));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      this.probe({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }

  /**
   * Undo is deliberate: reaching the previous letter only *arms* a backtrack.
   * It fires if the pointer stops there, turns there, or is released there.
   * Sliding straight past it on the way to the next letter (common in zig-zag
   * words) leaves the selection alone.
   */
  private probe(q: Pt): void {
    const sel = this.session.selection;
    if (!sel.length) return;
    if (this.probePrev) {
      const dx = q.x - this.probePrev.x, dy = q.y - this.probePrev.y;
      const d = dhypot(dx, dy);
      if (d > 0.01) {
        const mx = this.moveDir.x * 0.7 + (dx / d) * 0.3, my = this.moveDir.y * 0.7 + (dy / d) * 0.3;
        const m = dhypot(mx, my) || 1;
        this.moveDir = { x: mx / m, y: my / m };
      }
    }
    this.probePrev = q;
    const core = LETTER_RADIUS * (this.touch ? DRAG_CORE.touch : DRAG_CORE.mouse);

    const pb = this.pendingBack;
    if (pb) {
      if (sel.length < 2 || sel[sel.length - 2] !== pb.prev) {
        this.pendingBack = null;
      } else if (dhypot(pb.prev.rx - q.x, pb.prev.ry - q.y) >= core * 1.15) {
        const ex = q.x - pb.entry.x, ey = q.y - pb.entry.y;
        const el = dhypot(ex, ey) || 1;
        const turned = (ex / el) * pb.dir.x + (ey / el) * pb.dir.y < dcos((55 * Math.PI) / 180);
        this.pendingBack = null;
        if (turned) this.session.backtrack();
      } else {
        return; // still on the previous letter: wait to see where the pointer goes
      }
    }

    if (sel.length >= 2) {
      const prev = sel[sel.length - 2];
      if (dhypot(prev.rx - q.x, prev.ry - q.y) < core) {
        this.pendingBack = { prev, entry: q, dir: { ...this.moveDir } };
        return;
      }
    }
    const body = this.nearest(q, core, sel);
    if (body) this.session.extend(body);
  }

  /** Pointer resting on the previous letter: that's an undo. */
  private commitPendingBack(): void {
    if (!this.pendingBack) return;
    const sel = this.session.selection;
    if (sel.length >= 2 && sel[sel.length - 2] === this.pendingBack.prev) this.session.backtrack();
    this.pendingBack = null;
  }
}
