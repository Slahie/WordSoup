import { bowlNumber, easternDateKey, formatBowlNumber } from '../../game/daily';
import type { Dictionary } from '../../game/dictionary';
import { bindSessionEffects, rarityName } from '../../game/engine';
import { BUFFER_SIZE, comboMultiplier } from '../../game/rules';
import { renderKitchen } from '../../render/kitchen';
import { makeCanvas } from '../../render/palette';
import { SoupRenderer } from '../../render/renderer';
import { RESULTS_DELAY_SECONDS } from '../../ui/hudModel';
import { drawPastaWord, pastaWordWidth } from '../../ui/PastaWord';
import { DT, FPS, READY_FRAMES, type Replay, type WordMoment } from '../sim';
import { C, HudState, drawPanel, rawText } from './hud';
import { VERTICAL_MARK_BELOW, worldToCss, type Box, type GameLayout } from './layout';

// Builds each recording frame from the real game renderers: the kitchen
// (renderKitchen), the soup (SoupRenderer, driven by the replayed session and
// its real session effects), the HUD, a cursor, and the end card. The footage
// looks like an ordinary screen recording of a practice game: no zoom, no
// labels, a standard mouse pointer. The one thing added is the site address
// (WATERMARK), small, so viewers on social media know where to play. Developer
// UI (including the live view's "automated gameplay" tag) never touches this
// canvas, so it can never appear in footage.

export interface FrameOptions {
  cursor: boolean;
  scanlines: boolean;
  /** Opt-in overlays (off by default): burned-in hook text and word call-outs. */
  hook: string | null;
  callouts: WordMoment[];
  /** Vertical frame: leave the word band empty for an overlay drawn on top (session videos). */
  hideBand?: boolean;
  /** Zoomed frames (session videos): leave out the word band and the site address, which drawFixed then adds unzoomed. */
  bare?: boolean;
}

const PIXEL = '"Press Start 2P", monospace';
const BODY = '"Soup Glyphs", "Pixelify Sans", "Courier New", monospace';

/** Shown in every recording frame: small during play, large on the end card. */
export const WATERMARK = 'wordsoup.io';
/** Seconds the end card takes to fade in. */
const END_CARD_FADE = 0.25;

// The standard arrow pointer (tip at 0,0), in screen pixels at 100% scaling. Drawn at 150%, a common
// Windows display scale, so it reads like the system cursor in a 1080p screen capture.
const ARROW: [number, number][] = [[0, 0], [0, 16.5], [4.1, 12.6], [6.9, 18.9], [9.6, 17.8], [6.9, 11.8], [12.1, 11.8]];
const ARROW_SCALE = 1.5;

export class Compositor {
  readonly canvas: HTMLCanvasElement;
  readonly renderer = new SoupRenderer();
  readonly hud: HudState;
  private ctx: CanvasRenderingContext2D;
  private kitchen: HTMLCanvasElement;
  private off: () => void;
  private t = 0;
  /** Bot bowls use random seeds, like practice: the end card is titled the way a practice game's results are. */
  private bowl = bowlNumber(easternDateKey());
  readonly width: number;
  readonly height: number;

  constructor(readonly L: GameLayout, readonly replay: Replay, private dict: Dictionary, canvas?: HTMLCanvasElement) {
    this.width = Math.round(L.view.w * L.dpr);
    this.height = Math.round(L.view.h * L.dpr);
    this.canvas = canvas ?? makeCanvas(this.width, this.height);
    // Resizing clears the canvas: only do it when needed, so the live view never flashes black between passes.
    if (this.canvas.width !== this.width) this.canvas.width = this.width;
    if (this.canvas.height !== this.height) this.canvas.height = this.height;
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.kitchen = kitchenFor(L);
    this.hud = new HudState(L);
    const s = replay.session;
    const offFx = bindSessionEffects(s, this.renderer, () => false);
    const offHud = s.on((e) => this.hud.event(e, this.t));
    this.off = () => {
      offFx();
      offHud();
    };
  }

  dispose(): void {
    this.off();
  }

  get frame(): number {
    return this.replay.frame;
  }

  /** Advance one frame: replay input, physics, effects and HUD state. Call for every frame, drawn or not. */
  step(): void {
    const r = this.replay;
    const f = r.frame + 1;
    this.t = f * DT;
    if (f === READY_FRAMES) this.hud.start(this.t);
    r.step();
    const s = r.session;
    this.hud.tick(s, this.t);
    this.renderer.render(s, { highContrast: false, reducedMotion: false, pointer: r.input.trailPointer, heat: s.comboLevel }, DT);
  }

  /** Draw the current frame into `canvas`. */
  draw(o: FrameOptions): void {
    const L = this.L, dpr = L.dpr, f = this.replay.frame, t = this.t;
    const g = this.ctx;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.kitchen, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (o.scanlines) scanlines(g, 0, 0, L.view.w, L.view.h);

    const j = this.hud.jolt(t);
    g.setTransform(1, 0, 0, 1, 0, 0);
    const size = BUFFER_SIZE * L.device;
    g.drawImage(this.renderer.buffer, Math.round((L.bowl.x + j.x) * dpr), Math.round((L.bowl.y + j.y) * dpr), size, size);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (o.scanlines) scanlines(g, L.bowl.x + j.x, L.bowl.y + j.y, L.bowl.w, L.bowl.h);

    const s = this.replay.session;
    this.hud.draw(g, s, this.dict, t, o.hideBand || o.bare);
    this.hud.drawBowlOverlays(g, t);
    const rec = this.replay.record;
    const cardF = rec.endFrame + Math.round(RESULTS_DELAY_SECONDS * FPS);
    const card = rec.endFrame >= 0 && f >= cardF ? (f - cardF) / FPS : -1;
    if (card >= 0) drawEndCard(g, rec.summary, card, this.bowl, L.view, L.band ? L.band.y + 40 : 196);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (o.hook) {
      if (L.caption) drawCaptionHook(g, o.hook, L.caption);
      else drawHook(g, o.hook);
    }
    // The vertical frame's word band already shows every word large.
    if (!L.band) for (const w of o.callouts) {
      const d = (f - w.frame) / FPS;
      if (d >= 0 && d < 2.8) drawCallout(g, w, d);
    }
    // Once the end card has faded in, it shows the address large instead.
    if (card < END_CARD_FADE && !o.bare) drawWatermark(g, L);
    // The pointer is on top of everything, as the system cursor is in a screen capture.
    if (o.cursor) this.drawCursor(g, f);
  }

  /** What a `bare` frame left out, so the word and the address stay readable while the picture behind them is zoomed. */
  drawFixed(g: CanvasRenderingContext2D, hideBand = false): void {
    const B = this.L.band, s = this.replay.session;
    if (B && !hideBand && this.hud.bandWord(s, this.t)) {
      // Dark behind the word: the soup's own letters are under it now.
      g.fillStyle = 'rgba(16, 13, 9, 0.78)';
      g.fillRect(B.x, B.y, B.w, B.h);
      this.hud.drawBand(g, B, s, this.dict, this.t);
    }
    drawWatermark(g, this.L);
  }

  /** The system's standard arrow pointer: white with a black outline and a soft shadow. Pressing doesn't change it. */
  private drawCursor(g: CanvasRenderingContext2D, f: number): void {
    const c = this.replay.cursorAt(f);
    const p = worldToCss(this.L, c.x, c.y);
    const dpr = this.L.dpr;
    g.save();
    g.translate(p.x, p.y);
    g.scale(ARROW_SCALE, ARROW_SCALE);
    g.beginPath();
    ARROW.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.lineJoin = 'miter';
    g.shadowColor = 'rgba(0, 0, 0, 0.4)';
    g.shadowBlur = 3 * dpr;
    g.shadowOffsetX = 1.5 * dpr;
    g.shadowOffsetY = 1.5 * dpr;
    g.fillStyle = '#ffffff';
    g.fill();
    g.shadowColor = 'transparent';
    g.lineWidth = 1;
    g.strokeStyle = '#000000';
    g.stroke();
    g.restore();
  }
}

const kitchenCache = new Map<string, HTMLCanvasElement>();
function kitchenFor(L: GameLayout): HTMLCanvasElement {
  const key = `${L.frame}:${L.dpr}`;
  const hit = kitchenCache.get(key);
  if (hit) return hit;
  const canvas = makeCanvas(1, 1);
  renderKitchen(canvas, {
    width: L.view.w, height: L.view.h, dpr: L.dpr, scale: L.device, bowl: L.bowlCircle,
    keepOut: L.band ? [L.hud, L.band] : [L.cornerLeft, L.cornerRight, L.hud, L.below],
  });
  kitchenCache.set(key, canvas);
  return canvas;
}

/**
 * The site address in small white text, on every frame until the end card (which shows it large), centred horizontally. Vertical:
 * in the gap between the HUD and the word band (layout.ts leaves room for it), where eyes go every time a word is
 * served and well clear of the platform's top and bottom overlays. Landscape: at the bottom of the frame.
 */
function drawWatermark(g: CanvasRenderingContext2D, L: GameLayout): void {
  const size = L.band ? 10 : 16;
  const outline: [number, number][] = [[1, 1], [-1, 1], [1, -1], [-1, -1], [0, 2]];
  const baseline = L.band ? L.band.y - VERTICAL_MARK_BELOW : L.view.h - 16;
  rawText(g, WATERMARK, Math.round(L.view.w / 2), Math.round(baseline), `${size}px ${PIXEL}`, 'center', '#ffffff', outline, 0);
}

function scanlines(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  g.fillStyle = 'rgba(0, 0, 0, 0.18)';
  for (let yy = y + 2; yy < y + h; yy += 3) g.fillRect(x, yy, w, 1);
}

/**
 * Results card at the end of a round, in the style of the results screen, titled as a practice game's results
 * are ("PRACTICE BOWL #n · NOT RANKED"). Every number is the real summary; nothing about the player (personal
 * best, streak) is shown, since the bot has none.
 */
function drawEndCard(
  g: CanvasRenderingContext2D, s: import('../../game/session').RunSummary, d: number, bowl: number, view: { w: number; h: number }, top: number,
): void {
  const fade = Math.min(1, Math.floor((d / END_CARD_FADE) * 3) / 3);
  g.globalAlpha = fade;
  g.fillStyle = 'rgba(12, 10, 7, 0.82)';
  g.fillRect(0, 0, view.w, view.h);
  const cx = view.w / 2;
  let y = top;
  rawText(g, `PRACTICE BOWL ${formatBowlNumber(bowl)}`, cx, y, `14px ${PIXEL}`, 'center', C.pasta, [[2, 2]], 0);
  y += 22;
  rawText(g, 'NOT RANKED', cx, y, `9px ${PIXEL}`, 'center', C.brothHi, [[2, 2]], 0);
  y += 86;
  const k = Math.min(1, d / 1.5);
  const shown = Math.round(s.score * (1 - Math.pow(1 - k, 3)));
  rawText(g, shown.toLocaleString(), cx, y, `56px ${PIXEL}`, 'center', C.gold, [[4, 4]], 0);
  y += 34;
  rawText(g, 'POINTS', cx, y, `13px ${BODY}`, 'center', C.muted, [[2, 2]], 1);

  // Where to play, large, right under the score: the card is the clip's last frame, the one a looping reel
  // shows again before each replay, and this spot stays above the platform's caption.
  y += 46;
  // "PLAY FOR FREE AT", with FREE in gold.
  const cta: [string, string][] = [['PLAY FOR ', C.text], ['FREE', C.gold], [' AT', C.text]];
  const ctaFont = `12px ${PIXEL}`;
  g.font = ctaFont;
  let x = cx - g.measureText(cta.map(([s]) => s).join('')).width / 2;
  for (const [s, col] of cta) {
    rawText(g, s, x, y, ctaFont, 'left', col, [[2, 2]], 0);
    g.font = ctaFont;
    x += g.measureText(s).width;
  }
  y += 38;
  rawText(g, WATERMARK, cx, y, `24px ${PIXEL}`, 'center', '#ffffff', [[3, 3], [-1, 1], [1, -1], [-1, -1]], 0);

  y += 30;
  const panel = { x: cx - 260, y, w: 520, h: 0 };
  const rows: [string, string, boolean][] = [
    ['Words served', String(s.words.length), false],
    ['Longest word', s.longest ? `${s.longest.toUpperCase()} (${s.longest.length})` : '—', false],
    ['Rarest word', s.rarest ? `${s.rarest.word.toUpperCase()} · ${rarityName(s.rarest.tier)}` : '—', !!s.rarest && s.rarest.tier >= 2],
    ['Highest heat', `×${comboMultiplier(s.maxComboLevel).toFixed(1)}`, false],
    ['Golden word', s.goldenFound ? 'FOUND' : 'MISSED', s.goldenFound],
  ];
  const golden = s.golden && s.goldenFound;
  panel.h = 16 * 2 + rows.length * 30 + (golden ? 118 : 0);
  drawPanel(g, panel, C.line);
  let ry = panel.y + 16;
  if (golden) {
    rawText(g, 'GOLDEN WORD', cx, ry + 14, `13px ${BODY}`, 'center', C.muted, [[2, 2]], 1);
    const w = pastaWordWidth(s.golden);
    const art = makeCanvas(w, 22);
    drawPastaWord(art.getContext('2d')!, s.golden, 0, 0, d, true, 'gold', false);
    const sc = Math.max(2, Math.min(4, Math.floor(480 / w)));
    g.imageSmoothingEnabled = false;
    g.drawImage(art, Math.round(cx - (w * sc) / 2), Math.round(ry + 24), w * sc, 22 * sc);
    rawText(g, 'FOUND IT! +1000', cx, ry + 24 + 22 * sc + 14, `11px ${PIXEL}`, 'center', C.gold, [[2, 2]], 0);
    ry += 118;
  }
  for (const [key, val, gold] of rows) {
    const base = ry + 21;
    rawText(g, key, panel.x + 16, base, `17px ${BODY}`, 'left', C.text, [], 0);
    g.font = `17px ${BODY}`;
    const kw = g.measureText(key).width;
    g.font = `11px ${PIXEL}`;
    const vw = g.measureText(val).width;
    g.fillStyle = '#4a3c2c';
    for (let x = panel.x + 16 + kw + 8; x < panel.x + panel.w - 16 - vw - 8; x += 6) g.fillRect(x, base - 4, 3, 3);
    rawText(g, val, panel.x + panel.w - 16, base, `11px ${PIXEL}`, 'right', gold ? C.gold : C.pasta, [], 0);
    ry += 30;
  }
  g.globalAlpha = 1;
}

/** Optional burned-in hook text (highlight clips, off by default). Sits on the counter, clear of the bowl. */
function drawHook(g: CanvasRenderingContext2D, hook: string): void {
  g.font = `24px ${PIXEL}`;
  const maxW = 440;
  const words = hook.toUpperCase().split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (g.measureText(next).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  const lh = 40;
  const box = { x: 56, y: 150, w: maxW + 40, h: lines.length * lh + 34 };
  drawPanel(g, box, C.gold);
  lines.forEach((l, i) => rawText(g, l, box.x + 20, box.y + 17 + 26 + i * lh, `24px ${PIXEL}`, 'left', C.gold, [[3, 3]], 0));
}

/** Vertical: the optional hook sits in the caption band, below the bowl. */
function drawCaptionHook(g: CanvasRenderingContext2D, hook: string, band: Box): void {
  const maxW = band.w - 72;
  let size = 20;
  let lines: string[] = [];
  for (; size >= 12; size -= 2) {
    g.font = `${size}px ${PIXEL}`;
    lines = [];
    let cur = '';
    for (const w of hook.toUpperCase().split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${w}` : w;
      if (g.measureText(next).width > maxW && cur) {
        lines.push(cur);
        cur = w;
      } else cur = next;
    }
    if (cur) lines.push(cur);
    if (lines.length <= 3) break;
  }
  const lh = size * 1.6;
  const top = band.y + 22;
  lines.forEach((l, i) => rawText(g, l, band.x + band.w / 2, top + size + i * lh, `${size}px ${PIXEL}`, 'center', C.gold, [[3, 3], [-3, 3], [3, -3], [-3, -3]], 0));
}

/** Optional word call-out on the right-hand counter when a highlighted word is served. */
function drawCallout(g: CanvasRenderingContext2D, w: WordMoment, d: number): void {
  const p = Math.min(1, d / 0.4);
  const sc = 0.6 + 0.4 * (Math.floor(p * 4) / 4);
  const op = d > 2.4 ? 1 - Math.floor(((d - 2.4) / 0.4) * 4) / 4 : Math.floor(p * 4) / 4 || 0.25;
  const cx = 1920 - 300, cy = 470;
  const aw = pastaWordWidth(w.word);
  const art = makeCanvas(aw, 22);
  drawPastaWord(art.getContext('2d')!, w.word, 0, 0, d, true, w.golden || w.tier >= 2 ? 'gold' : 'valid', false);
  const ps = Math.max(2, Math.min(6, Math.floor(500 / aw)));
  g.save();
  g.globalAlpha = op;
  g.translate(cx, cy);
  g.scale(sc, sc);
  g.imageSmoothingEnabled = false;
  g.drawImage(art, Math.round((-aw * ps) / 2), Math.round(-22 * ps), aw * ps, 22 * ps);
  const tags = [`+${w.points.toLocaleString()}`, w.tier > 0 ? rarityName(w.tier) : '', w.comboLevel > 1 ? `×${comboMultiplier(w.comboLevel).toFixed(1)}` : ''].filter(Boolean).join(' · ');
  rawText(g, tags, 0, 34, `16px ${PIXEL}`, 'center', C.gold, [[3, 3], [-3, 3], [3, -3], [-3, -3]], 0);
  g.restore();
}

/** A small JPEG of the current output frame for the gallery. */
export function thumbnail(canvas: HTMLCanvasElement, w = 480): Promise<Blob> {
  const h = Math.round((w * canvas.height) / canvas.width);
  const c = makeCanvas(w, h);
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0, w, h);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('thumbnail failed'))), 'image/jpeg', 0.82));
}
