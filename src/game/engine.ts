import { BOWL_CX, BOWL_CY, BUFFER_SIZE, LETTER_RADIUS, RARITY } from './rules';
import type { Body } from './physics';
import type { GameSession, SessionEvent } from './session';
import { SoupRenderer } from '../render/renderer';
import { PAL } from '../render/palette';
import type { Settings } from '../store/settings';

// Hit radii, in letter radii. The press is generous; while dragging the pointer
// must pass close to a letter's centre, so sliding *between* two touching
// letters selects neither, and only one letter can be picked per probe.
const PRESS_RADIUS = { mouse: 1.4, touch: 1.8 };
const DRAG_CORE = { mouse: 0.78, touch: 0.95 };
const SWEEP_STEP = 0.75; // art px between probes along the pointer path

/**
 * Owns the canvas, the render loop and pointer input for one soup bowl. Runs
 * independently of React: the loop never waits for a component update.
 */
export class SoupEngine {
  readonly renderer = new SoupRenderer();
  onFrame: ((session: GameSession, dt: number) => void) | null = null;
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  private last = 0;
  private pointerId: number | null = null;
  private touch = false;
  private lastPt: { x: number; y: number } | null = null;
  private pointerWorld: { x: number; y: number } | null = null;
  private offSession: (() => void) | null = null;
  private probePrev: { x: number; y: number } | null = null;
  private moveDir = { x: 0, y: 0 }; // smoothed pointer direction
  private lastMoveAt = 0; // performance.now() of the last real pointer movement
  private pendingBack: { prev: Body; entry: { x: number; y: number }; dir: { x: number; y: number } } | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    public session: GameSession,
    private settings: () => Settings,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.bindSession();
    // Dev-only handle for automated playtests (stripped from production builds).
    if (import.meta.env.DEV) (window as unknown as { __soup: SoupEngine }).__soup = this;
  }

  start(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', this.onDown);
    c.addEventListener('pointermove', this.onMove);
    c.addEventListener('pointerup', this.onUp);
    c.addEventListener('pointercancel', this.onCancel);
    c.addEventListener('lostpointercapture', this.onLost);
    this.last = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  stop(): void {
    const c = this.canvas;
    c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointermove', this.onMove);
    c.removeEventListener('pointerup', this.onUp);
    c.removeEventListener('pointercancel', this.onCancel);
    c.removeEventListener('lostpointercapture', this.onLost);
    cancelAnimationFrame(this.raf);
    this.offSession?.();
  }

  /** Visual reactions to gameplay events (sound and HUD are handled by the UI layer). */
  private bindSession(): void {
    this.offSession = this.session.on((e: SessionEvent) => {
      const fx = this.renderer.effects;
      const reduced = this.settings().reducedMotion;
      switch (e.type) {
        case 'begin':
          fx.ripple(e.body.rx, e.body.ry, 4, 9, 0.5, PAL.brothHi);
          break;
        case 'word': {
          for (const b of e.removed) fx.splash(b.rx, b.ry, b.ch, b.ra, reduced);
          const cx = e.removed.reduce((s, b) => s + b.rx, 0) / e.removed.length;
          const cy = e.removed.reduce((s, b) => s + b.ry, 0) / e.removed.length;
          if (e.found.golden) fx.goldenBurst();
          else if (e.found.tier >= 2) fx.sparkle(cx, cy, reduced ? 6 : 16, PAL.gold, 12);
          if (e.comboUp) fx.heatBurst(e.comboLevel, reduced);
          break;
        }
        case 'spawn':
          fx.surfacing(e.body.x, e.body.y);
          break;
      }
    });
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
    this.last = now;
    // Resting on the previous letter for a moment commits the undo.
    if (this.pendingBack && now - this.lastMoveAt > 220) this.commitPendingBack();
    this.session.update(dt);
    const s = this.settings();
    this.renderer.render(
      this.session,
      {
        highContrast: s.highContrast,
        reducedMotion: s.reducedMotion,
        pointer: this.session.selecting && this.pointerId !== null ? this.pointerWorld : null,
        heat: this.session.comboLevel,
      },
      dt,
    );
    this.renderer.present(this.ctx);
    this.onFrame?.(this.session, dt);
  };

  // ---------- Coordinates ----------

  toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / r.width) * BUFFER_SIZE - BOWL_CX,
      y: ((clientY - r.top) / r.height) * BUFFER_SIZE - BOWL_CY,
    };
  }

  /** World point -> CSS pixels relative to the canvas' top-left corner. */
  toCanvasCss(x: number, y: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: ((x + BOWL_CX) / BUFFER_SIZE) * r.width, y: ((y + BOWL_CY) / BUFFER_SIZE) * r.height };
  }

  private nearest(p: { x: number; y: number }, radius: number, exclude: Body[]): Body | null {
    let best: Body | null = null, bestD = radius;
    for (const b of this.session.world.bodies) {
      if (exclude.includes(b)) continue;
      const d = Math.hypot(b.rx - p.x, b.ry - p.y);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  }

  // ---------- Pointer input ----------

  private onDown = (e: PointerEvent) => {
    if (this.pointerId !== null || !this.session.canSelect()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const p = this.toWorld(e.clientX, e.clientY);
    this.touch = e.pointerType !== 'mouse';
    const body = this.nearest(p, LETTER_RADIUS * (this.touch ? PRESS_RADIUS.touch : PRESS_RADIUS.mouse), []);
    if (!body) return;
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.pointerId = e.pointerId;
    this.lastPt = p;
    this.pointerWorld = p;
    this.probePrev = p;
    this.moveDir = { x: 0, y: 0 };
    this.pendingBack = null;
    this.lastMoveAt = performance.now();
    this.session.begin(body);
  };

  private onMove = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId || !this.session.selecting || !this.lastPt) return;
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [e]) {
      const p = this.toWorld(ev.clientX, ev.clientY);
      if (Math.hypot(p.x - this.lastPt.x, p.y - this.lastPt.y) > 0.4) this.lastMoveAt = performance.now();
      this.sweep(this.lastPt, p);
      this.lastPt = p;
    }
    this.pointerWorld = this.lastPt;
  };

  /** Swept detection: probe along the whole path so fast drags never skip a letter. */
  private sweep(a: { x: number; y: number }, b: { x: number; y: number }): void {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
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
  private probe(q: { x: number; y: number }): void {
    const sel = this.session.selection;
    if (!sel.length) return;
    if (this.probePrev) {
      const dx = q.x - this.probePrev.x, dy = q.y - this.probePrev.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.01) {
        const mx = this.moveDir.x * 0.7 + (dx / d) * 0.3, my = this.moveDir.y * 0.7 + (dy / d) * 0.3;
        const m = Math.hypot(mx, my) || 1;
        this.moveDir = { x: mx / m, y: my / m };
      }
    }
    this.probePrev = q;
    const core = LETTER_RADIUS * (this.touch ? DRAG_CORE.touch : DRAG_CORE.mouse);

    const pb = this.pendingBack;
    if (pb) {
      if (sel.length < 2 || sel[sel.length - 2] !== pb.prev) {
        this.pendingBack = null;
      } else if (Math.hypot(pb.prev.rx - q.x, pb.prev.ry - q.y) >= core * 1.15) {
        const ex = q.x - pb.entry.x, ey = q.y - pb.entry.y;
        const el = Math.hypot(ex, ey) || 1;
        const turned = (ex / el) * pb.dir.x + (ey / el) * pb.dir.y < Math.cos((55 * Math.PI) / 180);
        this.pendingBack = null;
        if (turned) this.session.backtrack();
      } else {
        return; // still on the previous letter: wait to see where the pointer goes
      }
    }

    if (sel.length >= 2) {
      const prev = sel[sel.length - 2];
      if (Math.hypot(prev.rx - q.x, prev.ry - q.y) < core) {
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

  private release(e: PointerEvent): boolean {
    if (e.pointerId !== this.pointerId) return false;
    this.pointerId = null;
    this.lastPt = null;
    this.pointerWorld = null;
    this.probePrev = null;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    return true;
  }

  private onUp = (e: PointerEvent) => {
    if (!this.release(e)) return;
    this.commitPendingBack(); // released on the previous letter = undo the last one
    this.session.submit();
  };

  private onCancel = (e: PointerEvent) => {
    if (!this.release(e)) return;
    this.pendingBack = null;
    this.session.cancel();
  };

  private onLost = (e: PointerEvent) => {
    if (e.pointerId === this.pointerId) {
      this.pointerId = null;
      this.lastPt = null;
      this.probePrev = null;
      this.pendingBack = null;
      this.session.cancel();
    }
  };
}

export function rarityName(tier: number): string {
  return RARITY[tier]?.name ?? '';
}

/**
 * Pixel scale for the bowl: device pixels per art pixel. Integer where it is
 * cheap, so pixels stay perfectly even. Fractional when an integer floor would
 * waste too much of the screen: on dense screens (unevenness is invisible) and
 * on low-DPI screens when the floor would lose more than 12% of the size.
 */
export function bowlScale(availCss: number, dpr: number): { device: number; css: number } {
  const target = (availCss * dpr) / BUFFER_SIZE;
  let device = target >= 1 ? Math.floor(target) : target;
  const loss = (target - device) / target;
  if ((dpr >= 2 && target >= 3 && loss > 0.06) || loss > 0.12) device = target;
  return { device, css: (device * BUFFER_SIZE) / dpr };
}

/** Extra space between the bowl and the HUD, as a fraction of the bowl size (the mat pokes out past the canvas). */
export const HUD_GAP_RATIO = 0.04;

/** Radius of the bowl plus its woven mat and shadow, as a fraction of the canvas size. */
export const BOWL_FOOTPRINT = 0.53;

/**
 * Largest gameplay bowl that leaves room for the HUD below it and never touches
 * the corner buttons. The content column is vertically centred, so shrinking
 * the bowl also moves it down, away from the buttons.
 */
export function fitGameBowl(vw: number, vh: number, dpr: number, bottomBlock: number): { device: number; css: number } {
  // The HUD gap grows with the bowl (hudGap), so budget for it too.
  let avail = Math.min(vw * 0.97, 760, (vh - bottomBlock - 20) / (1 + HUD_GAP_RATIO));
  let s = bowlScale(avail, dpr);
  for (let i = 0; i < 40; i++) {
    const top = Math.max(10, (vh - s.css * (1 + HUD_GAP_RATIO) - bottomBlock) / 2);
    const cx = vw / 2, cy = top + s.css / 2;
    // Corner buttons occupy roughly [8, 56] × [8, 64] (mirrored on the right).
    if (Math.hypot(cx - 56, cy - 64) >= s.css * BOWL_FOOTPRINT + 8) break;
    avail *= 0.97;
    s = bowlScale(avail, dpr);
  }
  return s;
}
