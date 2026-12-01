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
import { VIEW_H, VIEW_W, worldToCss, type GameLayout } from './layout';

// Builds each recording frame from the real game renderers: the kitchen
// (renderKitchen), the soup (SoupRenderer, driven by the replayed session and
// its real session effects), the HUD, a cursor, and the end card. Developer UI
// never touches this canvas, so it can never appear in footage.

export interface FrameOptions {
  cursor: boolean;
  scanlines: boolean;
  disclosure: boolean;
  hook: string | null;
  callouts: WordMoment[];
  zoom: { f0: number; f1: number; x: number; y: number } | null;
  zoomAmount: number;
}

const PIXEL = '"Press Start 2P", monospace';
const BODY = '"Pixelify Sans", "Courier New", monospace';

// Classic arrow pointer, drawn as pixel art. O = outline, W = fill.
const ARROW = [
  'O...........', 'OO..........', 'OWO.........', 'OWWO........', 'OWWWO.......', 'OWWWWO......', 'OWWWWWO.....', 'OWWWWWWO....',
  'OWWWWWWWO...', 'OWWWWWWWWO..', 'OWWWWWWWWWO.', 'OWWWWWWOOOOO', 'OWWWOWWO....', 'OWWOOWWO....', 'OWO..OWWO...', 'OO...OWWO...',
  'O.....OWWO..', '......OWWO..', '.......OO...',
];

export class Compositor {
  readonly canvas: HTMLCanvasElement;
  readonly renderer = new SoupRenderer();
  readonly hud: HudState;
  private ctx: CanvasRenderingContext2D;
  private scene: HTMLCanvasElement;
  private sctx: CanvasRenderingContext2D;
  private kitchen: HTMLCanvasElement;
  private off: () => void;
  private t = 0;
  private pressAt = -Infinity;
  private pressPt = { x: 0, y: 0 };
  private wasDown = false;
  readonly width: number;
  readonly height: number;

  constructor(readonly L: GameLayout, readonly replay: Replay, private dict: Dictionary, canvas?: HTMLCanvasElement) {
    this.width = Math.round(VIEW_W * L.dpr);
    this.height = Math.round(VIEW_H * L.dpr);
    this.canvas = canvas ?? makeCanvas(this.width, this.height);
    // Resizing clears the canvas: only do it when needed, so the live view never flashes black between passes.
    if (this.canvas.width !== this.width) this.canvas.width = this.width;
    if (this.canvas.height !== this.height) this.canvas.height = this.height;
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.scene = makeCanvas(this.width, this.height);
    this.sctx = this.scene.getContext('2d', { alpha: false })!;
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
    const c = r.cursorAt(f);
    if (c.down && !this.wasDown) {
      this.pressAt = this.t;
      this.pressPt = { x: c.x, y: c.y };
    }
    this.wasDown = c.down;
  }

  /** Draw the current frame into `canvas`. */
  draw(o: FrameOptions): void {
    const L = this.L, dpr = L.dpr, f = this.replay.frame, t = this.t;
    const z = zoomAt(o, f);
    const g = z > 1.0005 ? this.sctx : this.ctx;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.kitchen, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (o.scanlines) scanlines(g, 0, 0, VIEW_W, VIEW_H);

    const j = this.hud.jolt(t);
    g.setTransform(1, 0, 0, 1, 0, 0);
    const size = BUFFER_SIZE * L.device;
    g.drawImage(this.renderer.buffer, Math.round((L.bowl.x + j.x) * dpr), Math.round((L.bowl.y + j.y) * dpr), size, size);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (o.scanlines) scanlines(g, L.bowl.x + j.x, L.bowl.y + j.y, L.bowl.w, L.bowl.h);

    const s = this.replay.session;
    this.hud.draw(g, s, this.dict, t);
    this.hud.drawBowlOverlays(g, t);
    if (o.cursor) this.drawCursor(g, f, t);
    const rec = this.replay.record;
    const cardF = rec.endFrame + Math.round(RESULTS_DELAY_SECONDS * FPS);
    if (rec.endFrame >= 0 && f >= cardF) drawEndCard(g, rec.summary, (f - cardF) / FPS);

    const out = this.ctx;
    if (g !== out) {
      // Subtle camera zoom toward the action (highlight clips only). Smoothed, since it's a non-integer scale.
      out.setTransform(1, 0, 0, 1, 0, 0);
      out.imageSmoothingEnabled = true;
      out.imageSmoothingQuality = 'high';
      const focus = o.zoom ? worldToCss(L, o.zoom.x, o.zoom.y) : { x: VIEW_W / 2, y: VIEW_H / 2 };
      const fx = (L.bowlCircle.cx + (focus.x - L.bowlCircle.cx) * 0.6) * dpr;
      const fy = (L.bowlCircle.cy + (focus.y - L.bowlCircle.cy) * 0.6) * dpr;
      const sw = this.width / z, sh = this.height / z;
      const sx = Math.min(this.width - sw, Math.max(0, fx - sw / 2));
      // Keep the whole game column in view (bowl rim down to the word being spelled): never crop the HUD.
      const colTop = (L.bowl.y - 6) * dpr, colBottom = (L.below.y + L.below.h + 6) * dpr;
      let sy = fy - sh / 2;
      if (colBottom - colTop <= sh) sy = Math.min(colTop, Math.max(colBottom - sh, sy));
      sy = Math.min(this.height - sh, Math.max(0, sy));
      out.drawImage(this.scene, sx, sy, sw, sh, 0, 0, this.width, this.height);
    }
    out.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (o.hook) drawHook(out, o.hook);
    for (const w of o.callouts) {
      const d = (f - w.frame) / FPS;
      if (d >= 0 && d < 2.8) drawCallout(out, w, d);
    }
    if (o.disclosure) drawDisclosure(out);
  }

  private drawCursor(g: CanvasRenderingContext2D, f: number, t: number): void {
    const L = this.L;
    const c = this.replay.cursorAt(f);
    const p = worldToCss(L, c.x, c.y);
    // Click ring: a short pixel ripple where the button went down.
    const since = t - this.pressAt;
    if (since >= 0 && since < 0.3) {
      const q = worldToCss(L, this.pressPt.x, this.pressPt.y);
      const k = Math.floor((since / 0.3) * 5) / 5;
      g.globalAlpha = 0.9 * (1 - k);
      g.strokeStyle = C.text;
      g.lineWidth = 2;
      const r = 6 + k * 14;
      g.strokeRect(Math.round(q.x - r), Math.round(q.y - r), Math.round(r * 2), Math.round(r * 2));
      g.globalAlpha = 1;
    }
    const px = 2;
    const fill = c.down ? C.pasta : C.text;
    const x0 = Math.round(p.x), y0 = Math.round(p.y);
    g.globalAlpha = 0.45;
    g.fillStyle = C.ink;
    ARROW.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) if (row[x] !== '.') g.fillRect(x0 + x * px + 3, y0 + y * px + 3, px, px);
    });
    g.globalAlpha = 1;
    ARROW.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] === '.') continue;
        g.fillStyle = row[x] === 'O' ? C.ink : fill;
        g.fillRect(x0 + x * px, y0 + y * px, px, px);
      }
    });
  }
}

const kitchenCache = new Map<string, HTMLCanvasElement>();
function kitchenFor(L: GameLayout): HTMLCanvasElement {
  const key = `${L.dpr}`;
  const hit = kitchenCache.get(key);
  if (hit) return hit;
  const c = makeCanvas(1, 1);
  renderKitchen(c, {
    width: VIEW_W, height: VIEW_H, dpr: L.dpr, scale: L.device, bowl: L.bowlCircle,
    keepOut: [L.cornerLeft, L.cornerRight, L.hud, L.below],
  });
  kitchenCache.set(key, c);
  return c;
}

function zoomAt(o: FrameOptions, f: number): number {
  if (!o.zoom || o.zoomAmount <= 0) return 1;
  const ramp = 0.45 * FPS;
  const { f0, f1 } = o.zoom;
  let k = 0;
  if (f >= f0 && f <= f1) k = Math.min(1, (f - f0) / ramp, (f1 - f) / ramp);
  const e = k * k * (3 - 2 * k);
  return 1 + o.zoomAmount * e;
}

function scanlines(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  g.fillStyle = 'rgba(0, 0, 0, 0.18)';
  for (let yy = y + 2; yy < y + h; yy += 3) g.fillRect(x, yy, w, 1);
}

/** Results card at the end of a round, in the style of the results screen. Every number is the real summary. */
function drawEndCard(g: CanvasRenderingContext2D, s: import('../../game/session').RunSummary, d: number): void {
  const fade = Math.min(1, Math.floor((d / 0.25) * 3) / 3);
  g.globalAlpha = fade;
  g.fillStyle = 'rgba(12, 10, 7, 0.82)';
  g.fillRect(0, 0, VIEW_W, VIEW_H);
  const cx = VIEW_W / 2;
  let y = 196;
  rawText(g, 'BOT BOWL', cx, y, `14px ${PIXEL}`, 'center', C.pasta, [[2, 2]], 0);
  y += 22;
  rawText(g, 'AUTOMATED GAMEPLAY · NOT RANKED', cx, y, `9px ${PIXEL}`, 'center', C.brothHi, [[2, 2]], 0);
  y += 86;
  const k = Math.min(1, d / 1.5);
  const shown = Math.round(s.score * (1 - Math.pow(1 - k, 3)));
  rawText(g, shown.toLocaleString(), cx, y, `56px ${PIXEL}`, 'center', C.gold, [[4, 4]], 0);
  y += 34;
  rawText(g, 'POINTS', cx, y, `13px ${BODY}`, 'center', C.muted, [[2, 2]], 1);

  y += 34;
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

/** Optional word call-out on the right-hand counter when a highlighted word is served. */
function drawCallout(g: CanvasRenderingContext2D, w: WordMoment, d: number): void {
  const p = Math.min(1, d / 0.4);
  const sc = 0.6 + 0.4 * (Math.floor(p * 4) / 4);
  const op = d > 2.4 ? 1 - Math.floor(((d - 2.4) / 0.4) * 4) / 4 : Math.floor(p * 4) / 4 || 0.25;
  const cx = VIEW_W - 300, cy = 470;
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

function drawDisclosure(g: CanvasRenderingContext2D): void {
  g.font = `9px ${PIXEL}`;
  const label = 'AUTOMATED GAMEPLAY';
  const w = g.measureText(label).width + 20;
  const box = { x: VIEW_W - w - 24, y: VIEW_H - 24 - 26, w, h: 26 };
  drawPanel(g, box, C.line);
  rawText(g, label, box.x + w / 2, box.y + 17, `9px ${PIXEL}`, 'center', C.muted, [], 0);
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
