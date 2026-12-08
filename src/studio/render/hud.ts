import type { Dictionary } from '../../game/dictionary';
import { rarityName } from '../../game/engine';
import { comboMultiplier } from '../../game/rules';
import { makeCanvas } from '../../render/palette';
import { drawPastaWord, pastaWordWidth } from '../../ui/PastaWord';
import type { GameSession, SessionEvent } from '../../game/session';
import {
  CLEARED_BANNER, COOK_BANNER, HINT_TEXT, READY_BANNER, RESCUE_BANNER, TIMES_UP_BANNER, feedbackFor, fmtTime, phaseBanner, potentialParts, runFeedback, runPopup, wordBanner, wordPopup,
  type BannerModel, type FeedbackKind, type PopupModel,
} from '../../ui/hudModel';
import { ICONS } from '../../ui/Icon';
import { drawSplitTimer } from '../../ui/SplitTimer';
import type { Box, GameLayout, TextSlot } from './layout';
import { worldToCss } from './layout';

// The game HUD, drawn on canvas for recordings. Text comes from the shared HUD
// model (the same strings the React HUD shows); positions come from the
// measured layout; the CSS keyframe animations (all `steps()`) are ported as
// functions of the recording clock.

export const C = {
  text: '#fff0d0', muted: '#bba67f', pasta: '#f5d58b', gold: '#ffcf45', good: '#a8c66c', bad: '#e07a55', brothHi: '#d56b2d',
  line: '#5e503d', ink: '#0c0a07', bg2: '#30251c', panel: 'rgba(16, 13, 9, 0.94)',
};
const HEAT_COLORS = [C.muted, '#d56b2d', '#e88a35', '#f0aa3c', '#ffbf3c', C.gold];
const PIP_COLORS = ['', '#a8462a', '#d56b2d', '#e88a35', '#f0aa3c', C.gold];
const PIXEL = '"Press Start 2P", monospace';
const SH2: [number, number][] = [[2, 2]];
const SH2X4: [number, number][] = [[2, 2], [-2, 2], [2, -2], [-2, -2]];
const SH3X4: [number, number][] = [[3, 3], [-3, 3], [3, -3], [-3, -3]];

interface Popup extends PopupModel {
  born: number;
  x: number; // CSS px relative to the bowl-wrap
  y: number;
}

/** Stepped keyframe interpolation, as CSS does it: `steps(n)` applies within each keyframe interval. */
function keyframes(p: number, frames: [number, number][], steps: number): number {
  if (p <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    const [p1, v1] = frames[i];
    const [p0, v0] = frames[i - 1];
    if (p <= p1) {
      const local = (p - p0) / (p1 - p0);
      const k = Math.floor(local * steps) / steps;
      return v0 + (v1 - v0) * k;
    }
  }
  return frames[frames.length - 1][1];
}

/** `blink`-style infinite animation: 1 → 0.35 → 1 with steps(2) per half. */
function blink(t: number, period: number): number {
  const p = (((t % period) + period) % period) / period;
  return p < 0.25 ? 1 : p < 0.5 ? 0.675 : p < 0.75 ? 0.35 : 0.675;
}

function mixHex(a: string, b: string, k: number): string {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) + (((pb >> s) & 255) - ((pa >> s) & 255)) * k);
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

/** The last served word, shown large in the vertical frame's word band. */
interface Served {
  word: string;
  points: number;
  tier: number;
  mult: number;
  born: number;
}

/** How long a served word stays in the band (unless the next drag starts first). */
const SERVED_SECONDS = 1.8;

export class HudState {
  stage: 'ready' | 'playing' | 'over' = 'ready';
  served: Served | null = null;
  private art = makeCanvas(1, 22);
  popups: Popup[] = [];
  banner: (BannerModel & { born: number }) | null = null;
  feedback: { born: number; text: string; kind: FeedbackKind } | null = null;
  joltAt = -Infinity;
  private heat = 0;
  heatAt = -Infinity;
  private lowAt: number | null = null;
  private warnAt: number | null = null;
  private hotAt: number | null = null;

  constructor(private L: GameLayout, private s: GameSession) {
    this.setBanner(READY_BANNER, 0);
  }

  setBanner(b: BannerModel, t: number): void {
    this.banner = { ...b, born: t };
  }

  start(t: number): void {
    this.stage = 'playing';
    this.setBanner(COOK_BANNER, t);
  }

  event(e: SessionEvent, t: number): void {
    const race = this.s.speedrun;
    const fb = race ? runFeedback(e) : feedbackFor(e);
    if (fb) this.feedback = { ...fb, born: t };
    switch (e.type) {
      case 'word': {
        if (e.comboUp) this.joltAt = t;
        this.served = { word: e.found.word.toUpperCase(), points: e.found.points, tier: e.found.tier, mult: e.score.comboMult, born: t };
        const cx = e.removed.reduce((s, b) => s + b.rx, 0) / e.removed.length;
        const cy = e.removed.reduce((s, b) => s + b.ry, 0) / e.removed.length;
        const p = worldToCss(this.L, cx, cy);
        this.popups = [...this.popups.slice(-5), { ...(race ? runPopup(e.removed.length) : wordPopup(e.found, e.score)), born: t, x: p.x - this.L.bowl.x, y: p.y - this.L.bowl.y }];
        const b = race ? null : wordBanner(e.comboUp, e.comboLevel);
        if (b) this.setBanner(b, t);
        break;
      }
      case 'phase':
        this.setBanner(phaseBanner(e.index), t);
        break;
      case 'rescue':
        this.setBanner(RESCUE_BANNER, t);
        break;
      case 'end':
        this.stage = 'over';
        this.setBanner(race && !this.s.world.bodies.length ? CLEARED_BANNER : TIMES_UP_BANNER, t);
        break;
    }
  }

  /** Per-frame upkeep: expire animations, track state-driven CSS classes. */
  tick(s: GameSession, t: number): void {
    this.popups = this.popups.filter((p) => t - p.born < 1.1);
    if (this.banner && !this.banner.stay && t - this.banner.born >= 1.3) this.banner = null;
    if (s.comboLevel !== this.heat) {
      this.heat = s.comboLevel;
      this.heatAt = t;
    }
    const low = Math.ceil(s.timeLeft) <= 10 && this.stage === 'playing';
    this.lowAt = low ? (this.lowAt ?? t) : null;
    const frac = Math.round((s.comboTimer / s.comboWindow) * 30) / 30;
    const cooling = s.comboLevel > 0 && frac < 0.34;
    this.warnAt = cooling ? (this.warnAt ?? t) : null;
    this.hotAt = s.comboLevel >= 5 ? (this.hotAt ?? t) : null;
  }

  /** Bowl jolt offset (CSS px) on a heat level-up: `jolt` 0.32s steps(4). */
  jolt(t: number): { x: number; y: number } {
    const d = t - this.joltAt;
    if (d < 0 || d >= 0.32) return { x: 0, y: 0 };
    const p = d / 0.32;
    const xs: [number, number][] = [[0, 0], [0.25, -4], [0.5, 4], [0.75, -2], [1, 0]];
    const ys: [number, number][] = [[0, -6], [0.25, 3], [0.5, -2], [0.75, 1], [1, 0]];
    return { x: keyframes(p, xs, 4), y: keyframes(p, ys, 4) };
  }

  /** `hideBand` leaves the vertical word band empty, and `hideBar` the HUD's place (a session video draws its own content there). */
  draw(ctx: CanvasRenderingContext2D, s: GameSession, dict: Dictionary, t: number, hideBand = false, hideBar = false): void {
    const L = this.L;
    if (hideBar) {
      if (L.band && !hideBand) this.drawBand(ctx, L.band, s, dict, t);
      return;
    }
    if (L.buttons) {
      drawButton(ctx, L.btnLeft, 'pause');
      drawButton(ctx, L.btnRight, 'sound');
    }

    if (L.run) {
      this.drawRunBar(ctx, L.run, s);
      this.drawBelow(ctx, s, dict, t);
      return;
    }

    // ---- HUD bar ----
    const heat = s.comboLevel;
    let line = C.line;
    if (heat === 3 || heat === 4) line = C.brothHi;
    if (heat >= 5) {
      const p = (((t - (this.hotAt ?? t)) % 0.4) + 0.4) % 0.4 / 0.4;
      line = p >= 0.25 && p < 0.75 ? C.brothHi : C.gold;
    }
    drawPanel(ctx, L.hud, line);

    text(ctx, 'SCORE', L.scoreLabel, 'left', C.muted, SH2);
    text(ctx, s.score.toLocaleString(), L.scoreVal, 'left', C.text, SH2);
    text(ctx, 'TIME', L.timeLabel, 'center', C.muted, SH2);
    const seconds = Math.ceil(s.timeLeft);
    const timeColor = s.phase === 2 ? C.brothHi : s.phase === 1 ? C.pasta : C.text;
    ctx.globalAlpha = this.lowAt !== null ? blink(t - this.lowAt, 0.5) : 1;
    text(ctx, fmtTime(seconds), L.timeVal, 'center', timeColor, SH2);
    ctx.globalAlpha = 1;

    // Heat: flame + label, multiplier (pops on change, flashes at ×3.0), pips, drain bar.
    drawIcon(ctx, 'flame', L.flame, C.muted, 2 * L.ui);
    text(ctx, ' HEAT', L.heatLabel, 'left', C.muted, SH2);
    const since = t - this.heatAt;
    let multColor = HEAT_COLORS[Math.min(heat, 5)];
    if (heat >= 5 && since >= 0.5) {
      const p = (((since - 0.5) % 0.3) + 0.3) % 0.3 / 0.3;
      multColor = p < 0.25 ? C.gold : p < 0.5 ? mixHex(C.gold, C.text, 0.5) : p < 0.75 ? C.text : mixHex(C.text, C.gold, 0.5);
    }
    const scale = heat > 0 && since < 0.5 ? keyframes(since / 0.5, [[0, 2], [0.4, 0.85], [0.7, 1.12], [1, 1]], 5) : 1;
    const hm = L.heatMult;
    ctx.save();
    const ox = hm.box.x + hm.box.w, oy = hm.box.y + hm.box.h / 2;
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    ctx.translate(-ox, -oy);
    text(ctx, `×${comboMultiplier(heat).toFixed(1)}`, hm, 'right', multColor, SH2);
    ctx.restore();

    const frac = Math.round((s.comboTimer / s.comboWindow) * 30) / 30;
    const cooling = heat > 0 && frac < 0.34;
    L.pips.forEach((b, k) => {
      const i = k + 1;
      const on = i <= heat;
      ctx.globalAlpha = on && i === heat && cooling && this.warnAt !== null ? blink(t - this.warnAt, 0.3) : 1;
      ctx.fillStyle = on ? PIP_COLORS[i] : '#2a2119';
      ctx.fillRect(b.x, b.y, b.w, b.h);
      if (on) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
        ctx.fillRect(b.x, b.y, b.w, 3);
        insetRing(ctx, b, 2, 'rgba(0, 0, 0, 0.35)');
      } else insetRing(ctx, b, 2, '#4a3c2c');
      ctx.globalAlpha = 1;
    });
    const d = L.drain;
    ctx.fillStyle = '#2a2119';
    ctx.fillRect(d.x, d.y, d.w, d.h);
    ctx.fillStyle = heat >= 5 ? C.gold : C.brothHi;
    const fw = d.w * frac;
    ctx.fillRect(d.x + d.w - fw, d.y, fw, d.h);

    // ---- The line under the HUD (the vertical frame has a large word band instead) ----
    if (L.band) {
      if (!hideBand) this.drawBand(ctx, L.band, s, dict, t);
      return;
    }
    this.drawBelow(ctx, s, dict, t);
  }

  /** Speedrun mode: the label at the top, the timer, and words, letters left and best time (the bot has none). */
  private drawRunBar(ctx: CanvasRenderingContext2D, run: NonNullable<GameLayout['run']>, s: GameSession): void {
    const L = this.L;
    text(ctx, 'Speedrun', run.status, 'center', C.pasta, []);
    drawSplitTimer(ctx, Math.round(s.elapsed * 1000), run.x, run.y, run.size);
    drawPanel(ctx, L.hud, C.line);
    text(ctx, 'WORDS', L.scoreLabel, 'left', C.muted, SH2);
    text(ctx, String(s.found.length), L.scoreVal, 'left', C.text, SH2);
    text(ctx, 'LETTERS LEFT', L.timeLabel, 'center', C.muted, SH2);
    text(ctx, String(s.world.bodies.length), L.timeVal, 'center', C.text, SH2);
    text(ctx, 'BEST', L.heatLabel, 'right', C.muted, SH2);
    text(ctx, '–', L.heatMult, 'right', C.text, SH2);
  }

  /** The line under the HUD: the word being dragged, else the last result. */
  private drawBelow(ctx: CanvasRenderingContext2D, s: GameSession, dict: Dictionary, t: number): void {
    const L = this.L;
    const word = s.selecting ? s.currentWord : '';
    if (word) {
      const status = s.wordStatus();
      text(ctx, word, L.word, 'center', status === 'valid' ? C.good : status === 'duplicate' ? C.muted : C.text, SH2);
      const parts = potentialParts(true, s.potentialBase(), status, status === 'valid' ? dict.tier(word) : -1, s.nextComboLevel());
      if (parts && !s.speedrun) runs(ctx, [[parts[0], C.pasta], ...parts.slice(1).map((p) => [` · ${p}`, C.muted] as [string, string])], L.potential, SH2);
    } else if (this.feedback) {
      const k = Math.min(3, Math.floor(((t - this.feedback.born) / 0.25) * 3));
      ctx.globalAlpha = k >= 3 ? 1 : k / 3;
      const color = { bad: C.bad, good: C.good, gold: C.gold, info: C.muted }[this.feedback.kind];
      text(ctx, this.feedback.text, L.feedback, 'center', color, SH2, k >= 3 ? 0 : 6 - k * 2);
      ctx.globalAlpha = 1;
    } else if (this.stage === 'playing' && s.found.length === 0) {
      text(ctx, HINT_TEXT.toUpperCase(), L.hint, 'center', C.muted, SH2);
    }
  }

  /** The band is showing a word (being dragged, or just served). */
  bandWord(s: GameSession, t: number): boolean {
    return (s.selecting && !!s.currentWord) || (!!this.served && t - this.served.born < SERVED_SECONDS && !(this.feedback && this.feedback.born > this.served.born));
  }

  /**
   * Vertical word band: the word being dragged, in large letters coloured by whether it counts; then each served
   * word as pasta letters with what it earned, so a phone viewer can read every word from across the room.
   */
  drawBand(ctx: CanvasRenderingContext2D, B: Box, s: GameSession, dict: Dictionary, t: number): void {
    const cx = B.x + B.w / 2;
    const asc = this.L.pixelAscent;
    const fit = (str: string, max: number) => Math.max(10, Math.min(max, Math.floor((B.w - 8) / Math.max(1, str.length))));
    const word = s.selecting ? s.currentWord : '';
    // A later message (a rejected word, the heat cooling off) replaces the served word.
    const newer = this.feedback && this.served && this.feedback.born > this.served.born;
    const served = this.served && !newer && t - this.served.born < SERVED_SECONDS ? this.served : null;
    if (word) {
      const status = s.wordStatus();
      const size = fit(word, 36);
      const parts = potentialParts(true, s.potentialBase(), status, status === 'valid' ? dict.tier(word) : -1, s.nextComboLevel());
      const sub = 13;
      const h = asc * size + (parts ? 10 + asc * sub : 0);
      const top = B.y + (B.h - h) / 2;
      rawText(ctx, word, cx, top + asc * size, `${size}px ${PIXEL}`, 'center', status === 'valid' ? C.good : status === 'duplicate' ? C.muted : C.text, SH3X4, 0);
      if (parts) {
        const line = [parts[0], ...parts.slice(1)].join(' · ');
        rawText(ctx, line, cx, top + asc * size + 10 + asc * sub, `${sub}px ${PIXEL}`, 'center', C.pasta, SH2X4, 0);
      }
      return;
    }
    if (served) {
      const d = t - served.born;
      const aw = pastaWordWidth(served.word);
      if (this.art.width !== aw) this.art.width = aw;
      const a = this.art.getContext('2d')!;
      a.clearRect(0, 0, aw, 22);
      const gold = served.tier >= 2;
      drawPastaWord(a, served.word, 0, 0, d, true, gold ? 'gold' : 'valid', false);
      // Whole device pixels per art pixel keep the pasta letters crisp.
      const dpr = this.L.dpr;
      const ds = Math.max(1, Math.min(Math.floor(3 * dpr), Math.floor(((B.w - 8) * dpr) / aw)));
      const sc = ds / dpr;
      const tags = [`+${served.points.toLocaleString()}`, served.tier > 0 ? rarityName(served.tier) : '', served.mult > 1 ? `HEAT ×${served.mult.toFixed(1)}` : '']
        .filter(Boolean).join(' · ');
      const sub = 14;
      const h = 22 * sc + 8 + asc * sub;
      const top = B.y + (B.h - h) / 2;
      const pop = keyframes(Math.min(1, d / 0.24), [[0, 0.55], [0.6, 1.08], [1, 1]], 4);
      const fade = d > SERVED_SECONDS - 0.3 ? 1 - Math.floor(((d - (SERVED_SECONDS - 0.3)) / 0.3) * 4) / 4 : 1;
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.translate(cx, top + h / 2);
      ctx.scale(pop, pop);
      ctx.translate(-cx, -(top + h / 2));
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.art, cx - (aw * sc) / 2, top, aw * sc, 22 * sc);
      rawText(ctx, tags, cx, top + 22 * sc + 8 + asc * sub, `${sub}px ${PIXEL}`, 'center', gold ? C.gold : C.good, SH2X4, 0);
      ctx.restore();
      return;
    }
    if (this.feedback && t - this.feedback.born < 1.6) {
      const size = fit(this.feedback.text, 16);
      const color = { bad: C.bad, good: C.good, gold: C.gold, info: C.muted }[this.feedback.kind];
      rawText(ctx, this.feedback.text, cx, B.y + (B.h + asc * size) / 2, `${size}px ${PIXEL}`, 'center', color, SH2X4, 0);
    } else if (this.stage === 'playing' && s.found.length === 0) {
      const size = fit(HINT_TEXT, 13);
      rawText(ctx, HINT_TEXT.toUpperCase(), cx, B.y + (B.h + asc * size) / 2, `${size}px ${PIXEL}`, 'center', C.muted, SH2X4, 0);
    }
  }

  /** Pop-ups and banners: children of the bowl-wrap, so they jolt with it. */
  drawBowlOverlays(ctx: CanvasRenderingContext2D, t: number): void {
    const L = this.L;
    const j = this.jolt(t);
    const bx = L.bowl.x + j.x, by = L.bowl.y + j.y;
    const asc = L.pixelAscent, desc = L.pixelDescent;
    const lh = (px: number) => (asc + desc) * px;
    for (const p of this.popups) {
      const age = (t - p.born) / 1.1;
      const opacity = age < 0.7 ? 1 : 1 - Math.floor(((age - 0.7) / 0.3) * 8) / 8;
      const mt = -36 * (Math.floor(Math.min(1, age) * 8) / 8);
      const size = p.kind === 'gold' ? 18 : 14;
      const h = lh(size) + (p.sub ? 4 + lh(8) : 0);
      const top = by + p.y - h / 2 + mt;
      const color = p.kind === 'gold' ? C.gold : C.good;
      ctx.globalAlpha = opacity;
      rawText(ctx, p.text, bx + p.x, top + asc * size, `${size}px ${PIXEL}`, 'center', color, SH2X4, 0);
      if (p.sub) rawText(ctx, p.sub, bx + p.x, top + lh(size) + 4 + asc * 8, `8px ${PIXEL}`, 'center', color, SH2X4, 0);
      ctx.globalAlpha = 1;
    }
    const b = this.banner;
    if (b) {
      const d = t - b.born;
      let sc = 1, op = 1;
      if (b.stay) {
        const p = Math.min(1, d / 0.4);
        sc = keyframes(p, [[0, 0.6], [1, 1]], 4);
        op = keyframes(p, [[0, 0], [1, 1]], 4);
      } else {
        const p = Math.min(1, d / 1.3);
        sc = keyframes(p, [[0, 0.6], [0.2, 1.1], [0.3, 1], [1, 1]], 6);
        op = keyframes(p, [[0, 0], [0.2, 1], [0.8, 1], [1, 0]], 6);
      }
      const size = b.top ? 16 : b.big ? 30 : 22;
      const subSize = b.top ? 8 : 10;
      const gap = b.top ? 6 : 10;
      const h = lh(size) + (b.sub ? gap + lh(subSize) : 0);
      const cx = bx + L.bowl.w / 2, cy = by + L.bowl.h * (b.top ? 0.07 : 0.5);
      ctx.save();
      ctx.globalAlpha = op;
      ctx.translate(cx, cy);
      ctx.scale(sc, sc);
      rawText(ctx, b.text, 0, -h / 2 + asc * size, `${size}px ${PIXEL}`, 'center', C.gold, SH3X4, 0);
      if (b.sub) rawText(ctx, b.sub, 0, -h / 2 + lh(size) + gap + asc * subSize, `${subSize}px ${PIXEL}`, 'center', C.text, SH3X4, 0);
      ctx.restore();
    }
  }
}

// ---------- Drawing helpers (CSS px; callers set the dpr transform) ----------

function measure(ctx: CanvasRenderingContext2D, s: string, ls: number): number {
  if (!ls) return ctx.measureText(s).width;
  let w = 0;
  for (const ch of s) w += ctx.measureText(ch).width + ls;
  return w;
}

/** Text at an explicit baseline. CSS letter-spacing is added after every character, as browsers do. */
export function rawText(
  ctx: CanvasRenderingContext2D, s: string, x: number, baseline: number, font: string, align: 'left' | 'center' | 'right', color: string,
  shadows: [number, number][], ls: number,
): void {
  ctx.font = font;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const w = measure(ctx, s, ls);
  const x0 = align === 'left' ? x : align === 'center' ? x - w / 2 : x - w;
  const draw = (dx: number, dy: number, fill: string) => {
    ctx.fillStyle = fill;
    if (!ls) {
      ctx.fillText(s, x0 + dx, baseline + dy);
      return;
    }
    let cx = x0 + dx;
    for (const ch of s) {
      ctx.fillText(ch, cx, baseline + dy);
      cx += ctx.measureText(ch).width + ls;
    }
  };
  for (const [dx, dy] of shadows) draw(dx, dy, C.ink);
  draw(0, 0, color);
}

function text(ctx: CanvasRenderingContext2D, s: string, slot: TextSlot, align: 'left' | 'center' | 'right', color: string, shadows: [number, number][], dy = 0): void {
  const x = align === 'left' ? slot.box.x : align === 'center' ? slot.box.x + slot.box.w / 2 : slot.box.x + slot.box.w;
  rawText(ctx, s, x, slot.baseline + dy, slot.font, align, color, shadows, slot.letterSpacing);
}

/** Several coloured runs on one centred line. */
function runs(ctx: CanvasRenderingContext2D, parts: [string, string][], slot: TextSlot, shadows: [number, number][]): void {
  ctx.font = slot.font;
  const total = parts.reduce((w, [s]) => w + measure(ctx, s, slot.letterSpacing), 0);
  let x = slot.box.x + slot.box.w / 2 - total / 2;
  for (const [s, color] of parts) {
    rawText(ctx, s, x, slot.baseline, slot.font, 'left', color, shadows, slot.letterSpacing);
    x += measure(ctx, s, slot.letterSpacing);
  }
}

function insetRing(ctx: CanvasRenderingContext2D, b: Box, w: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(b.x, b.y, b.w, w);
  ctx.fillRect(b.x, b.y + b.h - w, b.w, w);
  ctx.fillRect(b.x, b.y + w, w, b.h - 2 * w);
  ctx.fillRect(b.x + b.w - w, b.y + w, w, b.h - 2 * w);
}

/** `.panel`: 3px notched border (box-shadows) and a 7px drop shadow. */
export function drawPanel(ctx: CanvasRenderingContext2D, b: Box, line: string, bg = C.panel): void {
  ctx.fillStyle = C.ink;
  ctx.fillRect(b.x, b.y + b.h + 3, b.w, 4);
  ctx.fillStyle = line;
  ctx.fillRect(b.x, b.y - 3, b.w, 3);
  ctx.fillRect(b.x, b.y + b.h, b.w, 3);
  ctx.fillRect(b.x - 3, b.y, 3, b.h);
  ctx.fillRect(b.x + b.w, b.y, 3, b.h);
  ctx.fillStyle = bg;
  ctx.fillRect(b.x, b.y, b.w, b.h);
}

/** `.btn.btn-icon` with a pixel icon. */
function drawButton(ctx: CanvasRenderingContext2D, b: Box, icon: keyof typeof ICONS): void {
  drawPanel(ctx, b, C.line, C.bg2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fillRect(b.x + b.w - 3, b.y, 3, b.h);
  ctx.fillRect(b.x, b.y + b.h - 3, b.w - 3, 3);
  ctx.fillStyle = 'rgba(255, 240, 208, 0.08)';
  ctx.fillRect(b.x, b.y, b.w - 3, 3);
  ctx.fillRect(b.x, b.y + 3, 3, b.h - 6);
  const rows = ICONS[icon];
  const iw = rows[0].length * 3, ih = rows.length * 3;
  drawIcon(ctx, icon, { x: b.x + (b.w - iw) / 2, y: b.y + (b.h - ih) / 2, w: iw, h: ih }, C.text, 3);
}

export function drawIcon(ctx: CanvasRenderingContext2D, name: keyof typeof ICONS, box: Box, color: string, size: number): void {
  ctx.fillStyle = color;
  ICONS[name].forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === '#') ctx.fillRect(box.x + x * size, box.y + y * size, size, size);
  });
}
