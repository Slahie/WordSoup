import type { Body } from '../game/physics';
import type { GameSession, WordStatus } from '../game/session';
import { BOWL_CX, BOWL_CY, BROTH_RADIUS, BUFFER_SIZE } from '../game/rules';
import { bowlArt, type BowlArt } from './bowlArt';
import { Effects } from './effects';
import { PAL, makeCanvas } from './palette';
import { SPRITE_HALF, angleBucket, letterSprite, shadowSprite, type LetterState } from './sprites';

export interface RenderOptions {
  highContrast: boolean;
  reducedMotion: boolean;
  pointer: { x: number; y: number } | null; // world coords of the active pointer while selecting
  heat: number; // current heat (combo) level 0..5
}

export const FULL_BOWL_VIEW = { x: 0, y: 0, size: BUFFER_SIZE };
export const PORTRAIT_BOWL_VIEW = { x: BOWL_CX - 78, y: BOWL_CY - 78, size: 156 };

function hash(x: number, y: number, t: number): number {
  let h = (x * 374761393 + y * 668265263 + t * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Draws the soup into a low-resolution art buffer (1 unit = 1 art pixel),
 * then scales it to the screen with nearest-neighbour sampling. Physics keeps
 * full float precision; only sprite placement snaps to the pixel grid.
 */
export class SoupRenderer {
  readonly buffer = makeCanvas(BUFFER_SIZE, BUFFER_SIZE);
  readonly effects = new Effects();
  private ctx = this.buffer.getContext('2d')!;
  private heatVis = 0; // smoothed heat for the visuals
  private tint: HTMLCanvasElement | null = null;

  render(session: GameSession, opts: RenderOptions, realDt: number): void {
    const ctx = this.ctx;
    const art = bowlArt();
    const world = session.world;
    const simDt = realDt * session.timeScale * (session.paused || session.status === 'ready' ? 0 : 1);
    const intensity = Math.max(0, Math.min(1, (world.flow.motion - 1) / 0.6));

    // Heat flares up fast and cools off slowly.
    const rate = opts.heat > this.heatVis ? 8 : 1.6;
    this.heatVis += (opts.heat - this.heatVis) * (1 - Math.exp(-rate * realDt));
    const heat = this.heatVis;
    this.effects.update(simDt, world, intensity, opts.reducedMotion, heat);
    const tick = Math.floor(this.effects.clock * 14);

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, BUFFER_SIZE, BUFFER_SIZE);
    ctx.drawImage(art.shadow, 0, 0);
    ctx.drawImage(opts.highContrast ? art.brothHC : art.broth, 0, 0);

    // A hot bowl glows: dithered warm tint over the broth.
    if (heat > 1.5 && !opts.highContrast) {
      ctx.globalAlpha = Math.min(0.35, (heat - 1.5) * 0.1) * (0.85 + 0.15 * Math.sin(this.effects.clock * 9));
      ctx.drawImage(this.brothTint(), 0, 0);
      ctx.globalAlpha = 1;
    }
    this.drawEdge(art, heat, tick);

    this.effects.drawUnder(ctx);

    // Interpolated pose = what the player sees (also used for picking).
    session.syncRenderPose();

    const status = session.selecting ? session.wordStatus() : 'none';
    this.drawTrail(session.selection, opts.pointer, status);

    const selected = new Set(session.selection);
    const selState: LetterState = status === 'valid' ? 'valid' : status === 'duplicate' ? 'dup' : 'selected';
    const t = world.time;
    for (const b of world.bodies) {
      if (t - b.born < 0.15) continue;
      const spr = shadowSprite(b.ch, angleBucket(b.ra));
      ctx.globalAlpha = opts.highContrast ? 0.7 : 0.5;
      ctx.drawImage(spr, Math.round(b.rx + BOWL_CX - SPRITE_HALF) + 1, Math.round(b.ry + BOWL_CY - SPRITE_HALF) + 1);
    }
    ctx.globalAlpha = 1;
    for (const b of world.bodies) {
      const age = t - b.born;
      const state: LetterState = selected.has(b) ? selState : age < 0.15 ? 'sub1' : age < 0.3 ? 'sub2' : age < 0.45 ? 'sub3' : 'normal';
      const spr = letterSprite(b.ch, angleBucket(b.ra), state, opts.highContrast, b.gold);
      ctx.drawImage(spr, Math.round(b.rx + BOWL_CX - SPRITE_HALF), Math.round(b.ry + BOWL_CY - SPRITE_HALF));
    }
    for (const b of world.bodies) if (b.gold) this.drawTwinkle(b, opts.reducedMotion ? 0 : Math.floor(this.effects.clock * 6) + b.id * 5);

    this.effects.drawOver(ctx, opts.highContrast);
    ctx.drawImage(art.rim, 0, 0);
    this.drawGlow(art, heat, tick);
    this.effects.drawEmbers(ctx);
    this.effects.drawSteam(ctx, intensity);
  }

  /** A little four-point star that winks at alternate corners of a golden letter. */
  private drawTwinkle(b: Body, beat: number): void {
    const arm = [1, 2, 1, 0, 0, 0][beat % 6];
    if (!arm) return;
    const side = Math.floor(beat / 6) % 2 ? -1 : 1;
    const x = Math.round(b.rx + BOWL_CX) + 5 * side, y = Math.round(b.ry + BOWL_CY) - 5 * side;
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.fillRect(x - arm, y, arm * 2 + 1, 1);
    this.ctx.fillRect(x, y - arm, 1, arm * 2 + 1);
  }

  private brothTint(): HTMLCanvasElement {
    if (this.tint) return this.tint;
    const c = makeCanvas(BUFFER_SIZE, BUFFER_SIZE);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = PAL.brothHi;
    for (let j = 0; j < BUFFER_SIZE; j++)
      for (let i = (j & 1); i < BUFFER_SIZE; i += 2)
        if (Math.hypot(i + 0.5 - BOWL_CX, j + 0.5 - BOWL_CY) < BROTH_RADIUS - 1) ctx.fillRect(i, j, 1, 1);
    this.tint = c;
    return c;
  }

  /** The broth boils hardest at the hot rim: flickering bright pixels along its edge. */
  private drawEdge(art: BowlArt, heat: number, tick: number): void {
    if (heat < 0.6) return;
    const ctx = this.ctx;
    const k5 = Math.min(1, heat / 5);
    const colors = heat >= 4.5 ? [PAL.gold, PAL.brothSpark, PAL.brothHi] : [PAL.brothSpark, PAL.brothHi, PAL.brothLight];
    const density = [0.6, 0.32, 0.14];
    art.edge.forEach((ring, k) => {
      ctx.fillStyle = colors[k];
      const d = density[k] * k5;
      for (const p of ring) {
        const tongue = 0.55 + 0.45 * Math.sin(p.a * 9) * Math.sin(tick * 0.35 + p.a * 3);
        if (hash(p.x, p.y, tick) < d * tongue) ctx.fillRect(p.x, p.y, 1, 1);
      }
    });
  }

  /** Heat haze around the outside of the rim, thicker and hotter with each heat level. */
  private drawGlow(art: BowlArt, heat: number, tick: number): void {
    if (heat < 0.6) return;
    const ctx = this.ctx;
    const k5 = Math.min(1, heat / 5);
    const rings = Math.min(art.glow.length, Math.ceil(heat * 0.8));
    const colors = heat >= 4.5 ? [PAL.gold, PAL.brothSpark, PAL.brothHi, PAL.brothLight] : [PAL.brothSpark, PAL.brothHi, PAL.brothLight, PAL.brothMid];
    for (let k = 0; k < rings; k++) {
      ctx.fillStyle = colors[k];
      const d = (0.85 - k * 0.18) * k5;
      for (const p of art.glow[k]) {
        const tongue = 0.5 + 0.5 * Math.sin(p.a * 11) * Math.sin(tick * 0.3 + p.a * 2);
        if (hash(p.x, p.y, tick >> 1) < d * tongue) ctx.fillRect(p.x, p.y, 1, 1);
      }
    }
  }

  private drawTrail(sel: Body[], pointer: { x: number; y: number } | null, status: WordStatus): void {
    if (!sel.length) return;
    const ctx = this.ctx;
    const color = status === 'valid' ? PAL.good : status === 'duplicate' ? PAL.dim : PAL.text;
    const pts = sel.map((b) => [Math.round(b.rx + BOWL_CX - 0.5), Math.round(b.ry + BOWL_CY - 0.5)] as const);
    for (let i = 1; i < pts.length; i++) {
      line(ctx, pts[i - 1][0] + 1, pts[i - 1][1] + 1, pts[i][0] + 1, pts[i][1] + 1, PAL.brothDeep, 2, 0);
      line(ctx, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], color, 2, 0);
    }
    if (pointer) {
      const last = pts[pts.length - 1];
      line(ctx, last[0], last[1], Math.round(pointer.x + BOWL_CX - 0.5), Math.round(pointer.y + BOWL_CY - 0.5), color, 1, 2);
    }
  }

  /** Draw the art buffer onto a display canvas with crisp, nearest-neighbour pixels. */
  present(display: CanvasRenderingContext2D, view = FULL_BOWL_VIEW): void {
    const c = display.canvas;
    display.imageSmoothingEnabled = false;
    display.clearRect(0, 0, c.width, c.height);
    display.drawImage(this.buffer, view.x, view.y, view.size, view.size, 0, 0, c.width, c.height);
  }
}

/** Bresenham line. thickness 2 draws a 2x2 brush; dash > 0 skips every other `dash` pixels. */
function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, color: string, thickness: number, dash: number): void {
  ctx.fillStyle = color;
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy, n = 0;
  for (;;) {
    if (!dash || Math.floor(n / dash) % 2 === 0) ctx.fillRect(x0, y0, thickness, thickness);
    n++;
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
    }
  }
}
