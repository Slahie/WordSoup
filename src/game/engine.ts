import { BOWL_CX, BOWL_CY, BUFFER_SIZE, RARITY } from './rules';
import { SelectionInput, type Pt } from './input';
import { RankedInput } from './ranked';
import type { GameSession, SessionEvent } from './session';
import { FULL_BOWL_VIEW, SoupRenderer } from '../render/renderer';
import { PAL } from '../render/palette';
import type { Settings } from '../store/settings';

/**
 * Owns the canvas, the render loop and pointer input for one soup bowl. Runs
 * independently of React: the loop never waits for a component update.
 * Turning pointer paths into words is SelectionInput's job; this class only
 * deals with DOM events, pointer capture and screen coordinates.
 */
export class SoupEngine {
  readonly renderer = new SoupRenderer();
  readonly input: SelectionInput;
  readonly ranked: RankedInput | null;
  onFrame: ((session: GameSession, dt: number) => void) | null = null;
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  private last = 0;
  private pointerId: number | null = null;
  private fingerDrag = false;
  private offSession: (() => void) | null = null;
  private view = FULL_BOWL_VIEW;

  constructor(
    private canvas: HTMLCanvasElement,
    public session: GameSession,
    private settings: () => Settings,
    ranked = false,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.ranked = ranked ? new RankedInput(session) : null;
    this.input = this.ranked?.input ?? new SelectionInput(session);
    this.offSession = bindSessionEffects(session, this.renderer, () => this.settings().reducedMotion);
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

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const real = this.last ? (now - this.last) / 1000 : 0;
    const dt = Math.min(0.1, real);
    this.last = now;
    if (this.ranked && this.session.status === 'playing') {
      // A speedrun is timed in real time: lag or a hidden tab never stops its clock.
      this.ranked.advance(this.session.speedrun ? real : dt);
    } else {
      this.input.tick(now); // resting on the previous letter for a moment commits the undo
      this.session.update(dt);
    }
    const s = this.settings();
    this.renderer.render(
      this.session,
      {
        highContrast: s.highContrast,
        reducedMotion: s.reducedMotion,
        pointer: this.pointerId !== null ? this.input.trailPointer : null,
        heat: Math.min(5, this.session.comboLevel), // the bowl is fully ablaze at 5
      },
      dt,
    );
    this.renderer.present(this.ctx, this.view);
    this.onFrame?.(this.session, dt);
  };

  // ---------- Coordinates ----------

  get touchPoint(): Pt | null {
    return this.pointerId !== null && this.fingerDrag ? this.input.trailPointer : null;
  }

  setView(view: typeof FULL_BOWL_VIEW): void {
    if (view === this.view) return;
    if (this.pointerId !== null) {
      const id = this.pointerId;
      this.pointerId = null;
      (this.ranked ?? this.input).cancel();
      if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
    }
    this.view = view;
  }

  toWorld(clientX: number, clientY: number): Pt {
    const r = this.canvas.getBoundingClientRect();
    const { x, y, size } = this.view;
    return {
      x: ((clientX - r.left) / r.width) * size + x - BOWL_CX,
      y: ((clientY - r.top) / r.height) * size + y - BOWL_CY,
    };
  }

  /** World point -> CSS pixels relative to the canvas' top-left corner. */
  toCanvasCss(x: number, y: number): Pt {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: ((x + BOWL_CX - this.view.x) / this.view.size) * r.width,
      y: ((y + BOWL_CY - this.view.y) / this.view.size) * r.height,
    };
  }

  // ---------- Pointer input ----------

  private onDown = (e: PointerEvent) => {
    if (this.pointerId !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const p = this.toWorld(e.clientX, e.clientY);
    const touch = e.pointerType !== 'mouse';
    if (!(this.ranked ? this.ranked.press(p, touch) : this.input.press(p, touch, performance.now()))) return;
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.pointerId = e.pointerId;
    this.fingerDrag = e.pointerType === 'touch';
  };

  private onMove = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    const points = (events.length ? events : [e]).map((ev) => this.toWorld(ev.clientX, ev.clientY));
    if (this.ranked) this.ranked.move(points);
    else this.input.move(points, performance.now());
  };

  private releaseCapture(e: PointerEvent): boolean {
    if (e.pointerId !== this.pointerId) return false;
    this.pointerId = null;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    return true;
  }

  private onUp = (e: PointerEvent) => {
    if (this.releaseCapture(e)) (this.ranked ?? this.input).release();
  };

  private onCancel = (e: PointerEvent) => {
    if (this.releaseCapture(e)) (this.ranked ?? this.input).cancel();
  };

  private onLost = (e: PointerEvent) => {
    if (e.pointerId === this.pointerId) {
      this.pointerId = null;
      (this.ranked ?? this.input).cancel();
    }
  };
}

/** Splashes, sparkles and heat bursts for gameplay events. Shared by the live engine and Soup Studio. */
export function bindSessionEffects(session: GameSession, renderer: SoupRenderer, reducedMotion: () => boolean): () => void {
  return session.on((e: SessionEvent) => {
    const fx = renderer.effects;
    const reduced = reducedMotion();
    switch (e.type) {
      case 'begin':
        fx.ripple(e.body.rx, e.body.ry, 4, 9, 0.5, PAL.brothHi);
        break;
      case 'word': {
        for (const b of e.removed) fx.splash(b.rx, b.ry, b.ch, b.ra, reduced);
        const cx = e.removed.reduce((s, b) => s + b.rx, 0) / e.removed.length;
        const cy = e.removed.reduce((s, b) => s + b.ry, 0) / e.removed.length;
        if (e.found.tier >= 2) fx.sparkle(cx, cy, reduced ? 6 : 16, PAL.gold, 12);
        for (const b of e.removed) if (b.gold) fx.sparkle(b.rx, b.ry, reduced ? 8 : 24, PAL.gold, 16);
        if (e.comboUp) fx.heatBurst(Math.min(5, e.comboLevel), reduced);
        break;
      }
      case 'spawn':
        fx.surfacing(e.body.x, e.body.y);
        break;
    }
  });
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
