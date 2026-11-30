import type { World } from '../game/physics';
import { BOWL_CX, BOWL_CY, BROTH_RADIUS, RIM_OUTER_RADIUS } from '../game/rules';
import { PAL, makeCanvas } from './palette';
import { SPRITE_HALF, angleBucket, letterSprite, type LetterState } from './sprites';

// Visual-only effects. These never affect gameplay, so they use Math.random.
// Everything on the soup's surface advances with *simulation* time, so it all
// slows to 10% together with the letters during word selection.

interface Herb { x: number; y: number; kind: number; oil: boolean }
interface Glint { x: number; y: number; life: number; max: number; wide: boolean }
interface Bubble { x: number; y: number; t: number; dur: number; size: number }
interface Ripple { x: number; y: number; t: number; dur: number; r0: number; r1: number; color: string }
interface Drop { x: number; y: number; z: number; vx: number; vy: number; vz: number; color: string }
interface Steam { x: number; y: number; t: number; dur: number; size: number; drift: number; phase: number }
interface Sink { ch: string; x: number; y: number; a: number; t: number }
interface Spark { x: number; y: number; t: number; dur: number; color: string; vx: number; vy: number }
interface Ember { x: number; y: number; t: number; dur: number; vx: number; color: string }

const rand = (a: number, b: number) => a + Math.random() * (b - a);

function randomInBroth(margin = 4): { x: number; y: number } {
  const r = Math.sqrt(Math.random()) * (BROTH_RADIUS - margin);
  const a = Math.random() * Math.PI * 2;
  return { x: Math.cos(a) * r, y: Math.sin(a) * r };
}

/** Dithered steam puffs, pre-rendered at a few sizes. */
const puffCache: HTMLCanvasElement[] = [];
function puff(size: number): HTMLCanvasElement {
  if (puffCache[size]) return puffCache[size];
  const d = size * 2 + 1;
  const c = makeCanvas(d, d);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = PAL.text;
  for (let j = 0; j < d; j++)
    for (let i = 0; i < d; i++) {
      const r = Math.hypot(i - size, j - size) / (size + 0.5);
      if (r > 1) continue;
      if (r < 0.55 ? (i + j) % 2 === 0 || r < 0.3 : (i + j) % 2 === 0 && (i % 2 === 0)) ctx.fillRect(i, j, 1, 1);
    }
  puffCache[size] = c;
  return c;
}

export class Effects {
  herbs: Herb[] = [];
  glints: Glint[] = [];
  bubbles: Bubble[] = [];
  ripples: Ripple[] = [];
  drops: Drop[] = [];
  steam: Steam[] = [];
  sinks: Sink[] = [];
  sparks: Spark[] = [];
  embers: Ember[] = [];
  /** Sim-time clock for flicker so heat effects slow down with the world. */
  clock = 0;
  private emberAcc = 0;
  private bubbleAcc = 0;
  private steamAcc = 0;
  private flow = new Float64Array(3);

  constructor() {
    for (let i = 0; i < 16; i++) {
      const p = randomInBroth(6);
      this.herbs.push({ ...p, kind: Math.floor(Math.random() * 4), oil: i >= 11 });
    }
    for (let i = 0; i < 30; i++) this.glints.push(this.newGlint(true));
    for (let i = 0; i < 6; i++) this.steam.push(this.newSteam(true));
  }

  private newGlint(randomAge = false): Glint {
    const p = randomInBroth(5);
    const max = rand(1.5, 4);
    return { ...p, max, life: randomAge ? Math.random() * max : 0, wide: Math.random() < 0.4 };
  }

  private newSteam(randomAge = false): Steam {
    const p = randomInBroth(10);
    const dur = rand(2.5, 4.5);
    return { ...p, t: randomAge ? Math.random() * dur : 0, dur, size: Math.floor(rand(2, 4)), drift: rand(-2, 2), phase: Math.random() * 6 };
  }

  ripple(x: number, y: number, r0 = 3, r1 = 10, dur = 0.6, color: string = PAL.brothHi): void {
    this.ripples.push({ x, y, t: 0, dur, r0, r1, color });
  }

  splash(x: number, y: number, ch: string, a: number, reduced: boolean): void {
    this.sinks.push({ ch, x, y, a, t: 0 });
    this.ripple(x, y, 4, 13, 0.7);
    const n = reduced ? 3 : 7;
    for (let i = 0; i < n; i++) {
      const ang = rand(0, Math.PI * 2), sp = rand(10, 24);
      this.drops.push({
        x, y, z: 1, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, vz: rand(18, 34),
        color: Math.random() < 0.5 ? PAL.brothHi : PAL.brothSpark,
      });
    }
  }

  surfacing(x: number, y: number): void {
    this.ripple(x, y, 3, 9, 0.6, PAL.brothLight);
  }

  sparkle(x: number, y: number, n: number, color: string, spread = 10): void {
    for (let i = 0; i < n; i++) {
      const ang = rand(0, Math.PI * 2), sp = rand(4, spread * 2);
      this.sparks.push({ x, y, t: 0, dur: rand(0.5, 1.1), color, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp });
    }
  }

  /** Heat level-up: a hot ring pulses out from the middle and embers jump off the rim. */
  heatBurst(level: number, reduced: boolean): void {
    const color = level >= 5 ? PAL.gold : level >= 3 ? PAL.brothSpark : PAL.brothHi;
    this.ripple(0, 0, 6, BROTH_RADIUS - 3, 0.9, color);
    if (level >= 3) this.ripple(0, 0, 2, BROTH_RADIUS - 18, 0.7, PAL.brothHi);
    const n = (reduced ? 8 : 18) + level * (reduced ? 2 : 6);
    for (let i = 0; i < n; i++) this.embers.push(this.newEmber(level, true));
  }

  private newEmber(level: number, rim = false): Ember {
    const a = Math.random() * Math.PI * 2;
    const r = rim ? BROTH_RADIUS - rand(0, 4) : Math.sqrt(Math.random()) * (BROTH_RADIUS - 6);
    const hot = level >= 5 ? [PAL.gold, PAL.text, PAL.brothSpark] : level >= 3 ? [PAL.brothSpark, PAL.gold, PAL.brothHi] : [PAL.brothHi, PAL.brothSpark];
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, t: 0, dur: rand(0.8, 1.8), vx: rand(-4, 4), color: hot[Math.floor(Math.random() * hot.length)] };
  }

  goldenBurst(): void {
    for (let i = 0; i < 70; i++) {
      const ang = (i / 70) * Math.PI * 2;
      const r = rand(10, BROTH_RADIUS - 6);
      this.sparks.push({
        x: Math.cos(ang) * r, y: Math.sin(ang) * r, t: -Math.random() * 0.5, dur: rand(0.8, 1.6), color: i % 3 ? PAL.gold : PAL.text,
        vx: Math.cos(ang) * rand(4, 12), vy: Math.sin(ang) * rand(4, 12),
      });
    }
    this.ripple(0, 0, 4, BROTH_RADIUS - 2, 1.3, PAL.gold);
    this.ripple(0, 0, 2, BROTH_RADIUS - 20, 1.0, PAL.gold);
  }

  /** simDt: world-time seconds this frame (10% during selection). intensity: 0 simmer .. 1 rolling boil. */
  /** heat: smoothed heat (combo) level, 0..5. Purely visual: it never touches the physics. */
  update(simDt: number, world: World, intensity: number, reduced: boolean, heat = 0): void {
    this.clock += simDt;
    const f = this.flow;
    const clampIn = (o: { x: number; y: number }, margin: number) => {
      const d = Math.hypot(o.x, o.y), lim = BROTH_RADIUS - margin;
      if (d > lim) {
        o.x *= lim / d;
        o.y *= lim / d;
      }
    };

    for (const h of this.herbs) {
      world.sampleFlow(h.x, h.y, f);
      h.x += f[0] * simDt * 0.9;
      h.y += f[1] * simDt * 0.9;
      clampIn(h, 5);
    }

    for (let i = 0; i < this.glints.length; i++) {
      const g = this.glints[i];
      world.sampleFlow(g.x, g.y, f);
      g.x += f[0] * simDt * 1.4;
      g.y += f[1] * simDt * 1.4;
      g.life += simDt;
      if (g.life > g.max || Math.hypot(g.x, g.y) > BROTH_RADIUS - 3) this.glints[i] = this.newGlint();
    }

    // Bubbles: more of them as the soup heats up.
    const bubbleRate = (0.5 + intensity * 4.5 + heat * 1.6) * (reduced ? 0.5 : 1);
    this.bubbleAcc += simDt * bubbleRate;
    while (this.bubbleAcc >= 1) {
      this.bubbleAcc -= 1;
      const p = randomInBroth(8);
      this.bubbles.push({ ...p, t: 0, dur: rand(0.5, 1.2), size: Math.random() < 0.25 + intensity * 0.4 ? 3 : 2 });
    }
    for (const b of this.bubbles) b.t += simDt;
    for (const b of this.bubbles) if (b.t >= b.dur) this.ripple(b.x, b.y, b.size, b.size + 5, 0.4, PAL.brothLight);
    this.bubbles = this.bubbles.filter((b) => b.t < b.dur);

    for (const r of this.ripples) r.t += simDt;
    this.ripples = this.ripples.filter((r) => r.t < r.dur);

    for (const d of this.drops) {
      d.x += d.vx * simDt;
      d.y += d.vy * simDt;
      d.z += d.vz * simDt;
      d.vz -= 110 * simDt;
    }
    for (const d of this.drops) if (d.z <= 0 && !reduced) this.ripple(d.x, d.y, 1, 4, 0.35, PAL.brothLight);
    this.drops = this.drops.filter((d) => d.z > 0);

    for (const s of this.sinks) s.t += simDt;
    this.sinks = this.sinks.filter((s) => s.t < 0.32);

    for (const s of this.sparks) {
      s.t += simDt;
      s.x += s.vx * simDt;
      s.y += s.vy * simDt;
    }
    this.sparks = this.sparks.filter((s) => s.t < s.dur);

    // Steam rises off the bowl; thicker at a rolling boil.
    // Embers rise off a hot bowl.
    if (heat >= 1.5) {
      this.emberAcc += simDt * (heat - 1) * (reduced ? 2 : 6);
      while (this.emberAcc >= 1) {
        this.emberAcc -= 1;
        this.embers.push(this.newEmber(Math.round(heat), Math.random() < 0.6));
      }
    }
    for (const e of this.embers) e.t += simDt;
    this.embers = this.embers.filter((e) => e.t < e.dur);

    const target = Math.round((reduced ? 3 : 6) + intensity * (reduced ? 4 : 14) + heat * (reduced ? 1 : 3));
    this.steamAcc += simDt * target * 0.35;
    while (this.steamAcc >= 1 && this.steam.length < target) {
      this.steamAcc -= 1;
      this.steam.push(this.newSteam());
    }
    if (this.steamAcc > 2) this.steamAcc = 2;
    for (const s of this.steam) s.t += simDt;
    this.steam = this.steam.filter((s) => s.t < s.dur);
  }

  drawUnder(ctx: CanvasRenderingContext2D): void {
    const X = (x: number) => Math.round(x + BOWL_CX - 0.5);
    const Y = (y: number) => Math.round(y + BOWL_CY - 0.5);

    for (const g of this.glints) {
      const k = g.life / g.max;
      const vis = Math.sin(k * Math.PI);
      if (vis < 0.25) continue;
      ctx.fillStyle = vis > 0.7 ? PAL.brothHi : PAL.brothLight;
      ctx.fillRect(X(g.x), Y(g.y), g.wide ? 2 : 1, 1);
    }

    for (const h of this.herbs) {
      const x = X(h.x), y = Y(h.y);
      if (h.oil) {
        ctx.fillStyle = PAL.brothHi;
        ctx.fillRect(x, y, 2, 2);
        ctx.fillStyle = PAL.brothSpark;
        ctx.fillRect(x, y, 1, 1);
        continue;
      }
      ctx.fillStyle = PAL.herb[0];
      if (h.kind === 0) ctx.fillRect(x, y, 2, 1);
      else if (h.kind === 1) ctx.fillRect(x, y, 1, 2);
      else if (h.kind === 2) {
        ctx.fillRect(x, y, 2, 2);
        ctx.fillStyle = PAL.herb[2];
        ctx.fillRect(x, y, 1, 1);
      } else {
        ctx.fillRect(x, y, 1, 1);
        ctx.fillStyle = PAL.herb[1];
        ctx.fillRect(x + 1, y + 1, 1, 1);
      }
    }

    for (const b of this.bubbles) {
      const k = b.t / b.dur;
      const r = Math.max(1, Math.round(b.size * Math.min(1, k * 1.6)));
      pixelCircle(ctx, X(b.x), Y(b.y), r, PAL.brothHi);
      ctx.fillStyle = PAL.brothSpark;
      ctx.fillRect(X(b.x) - Math.max(0, r - 1), Y(b.y) - Math.max(0, r - 1), 1, 1);
    }

    for (const r of this.ripples) {
      const k = r.t / r.dur;
      const e = 1 - (1 - k) * (1 - k);
      const rad = Math.round(r.r0 + (r.r1 - r.r0) * e);
      ctx.globalAlpha = 0.85 * (1 - k);
      pixelCircle(ctx, X(r.x), Y(r.y), rad, r.color, true);
      ctx.globalAlpha = 1;
    }
  }

  drawOver(ctx: CanvasRenderingContext2D, hc: boolean): void {
    const X = (x: number) => Math.round(x + BOWL_CX - 0.5);
    const Y = (y: number) => Math.round(y + BOWL_CY - 0.5);
    for (const s of this.sinks) {
      const k = s.t / 0.32;
      const state: LetterState = k < 0.33 ? 'sub3' : k < 0.66 ? 'sub2' : 'sub1';
      const spr = letterSprite(s.ch, angleBucket(s.a), state, hc);
      ctx.drawImage(spr, Math.round(s.x + BOWL_CX - SPRITE_HALF), Math.round(s.y + BOWL_CY - SPRITE_HALF));
    }
    for (const d of this.drops) {
      ctx.fillStyle = d.color;
      ctx.fillRect(X(d.x), Y(d.y - d.z), 1, 1);
    }
    for (const s of this.sparks) {
      if (s.t < 0) continue;
      const k = s.t / s.dur;
      ctx.fillStyle = s.color;
      const x = X(s.x), y = Y(s.y);
      if (k < 0.5) {
        ctx.fillRect(x - 1, y, 3, 1);
        ctx.fillRect(x, y - 1, 1, 3);
      } else ctx.fillRect(x, y, 1, 1);
    }
  }

  drawEmbers(ctx: CanvasRenderingContext2D): void {
    for (const e of this.embers) {
      const k = e.t / e.dur;
      const x = Math.round(e.x + BOWL_CX + e.vx * e.t + Math.sin(e.t * 7 + e.x) * 1.2);
      const y = Math.round(e.y + BOWL_CY - e.t * 22 - k * k * 10);
      if (k > 0.75 && Math.floor(e.t * 20) % 2) continue; // flicker out
      ctx.fillStyle = e.color;
      ctx.fillRect(x, y, 1, 1);
      if (k < 0.3) ctx.fillRect(x, y + 1, 1, 1);
    }
  }

  drawSteam(ctx: CanvasRenderingContext2D, intensity: number): void {
    for (const s of this.steam) {
      const k = s.t / s.dur;
      const rise = k * (14 + intensity * 10);
      const x = Math.round(s.x + BOWL_CX + s.drift * k * 6 + Math.sin(s.phase + k * 5) * 2);
      const y = Math.round(s.y + BOWL_CY - rise);
      if (Math.hypot(x - BOWL_CX, y - BOWL_CY) > RIM_OUTER_RADIUS + 6) continue;
      const size = Math.min(7, s.size + Math.floor(k * 4));
      ctx.globalAlpha = Math.sin(k * Math.PI) * (0.1 + intensity * 0.07);
      ctx.drawImage(puff(size), x - size, y - size);
    }
    ctx.globalAlpha = 1;
  }
}

/** Midpoint circle: a crisp 1-pixel ring. */
export function pixelCircle(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string, dotted = false): void {
  ctx.fillStyle = color;
  if (r <= 0) {
    ctx.fillRect(cx, cy, 1, 1);
    return;
  }
  let x = r, y = 0, err = 1 - r, n = 0;
  while (x >= y) {
    if (!dotted || n % 2 === 0) {
      ctx.fillRect(cx + x, cy + y, 1, 1); ctx.fillRect(cx + y, cy + x, 1, 1);
      ctx.fillRect(cx - y, cy + x, 1, 1); ctx.fillRect(cx - x, cy + y, 1, 1);
      ctx.fillRect(cx - x, cy - y, 1, 1); ctx.fillRect(cx - y, cy - x, 1, 1);
      ctx.fillRect(cx + y, cy - x, 1, 1); ctx.fillRect(cx + x, cy - y, 1, 1);
    }
    n++;
    y++;
    if (err < 0) err += 2 * y + 1;
    else {
      x--;
      err += 2 * (y - x) + 1;
    }
  }
}
