import { rarityName } from '../../game/engine';
import { comboMultiplier } from '../../game/rules';
import { makeCanvas } from '../../render/palette';
import { drawPastaWord, pastaWordWidth } from '../../ui/PastaWord';
import type { Compositor, FrameOptions } from '../render/compositor';
import { C, drawPanel, rawText } from '../render/hud';
import { worldToCss, type Box, type GameLayout } from '../render/layout';
import { FPS, type RoundRecord } from '../sim';
import { CARD, CHALLENGE_SECONDS, COUNT_SECONDS, type Featured, type MessageLine, type ShortCut, type ShortFx } from './plan';
import { outFrame, type EditedCut } from './edit';
import { bandTitle, clearBoard, customerBoard, lonelySign, turnCard, versusBoard, versusTally } from './boards';

// The edit on top of a session video's gameplay. The compositor draws the game exactly as a recording does
// (vertical frame); the director then frames it (the mouse-following zoom and the full-screen cuts, edit.ts) and adds what each video type
// needs: the challenge countdown, the big score card, the sentence building word by word. Everything is a
// function of the source frame, so the same frame always looks the same (the zoom's mouse-following camera is
// worked out for the whole cut up front).

const PIXEL = '"Press Start 2P", monospace';
const SH2: [number, number][] = [[2, 2], [-2, 2], [2, -2], [-2, -2]];
const SH3: [number, number][] = [[3, 3], [-3, 3], [3, -3], [-3, -3]];
const SH4: [number, number][] = [[4, 4], [-3, 3], [3, -3], [-3, -3]];
const DARK = 'rgba(16, 13, 9, 0.9)';
/** Zoom while following the mouse: moderate, so the hard follow stays watchable. */
const ZOOM = 1.3;
const UNZOOMED = 1.0005;
/** The videos with a board in place of the HUD (boards.ts): the hook they open on, in the word band, and how long it stays. */
const HOOKS: Partial<Record<ShortFx['k'], { lines: [string, string]; color: string }>> = {
  versus: { lines: ['SAME BOWL', 'THREE BRAINS'], color: C.gold },
  clear: { lines: ['NO REFILLS', 'CAN IT EAT EVERY LETTER?'], color: C.gold },
  customer: { lines: ['WAITING 20 MINUTES', 'FOR THIS ORDER'], color: C.bad },
};
const HOOK_SECONDS = 1.6;
/** How far the picture punches in when a big word lands, and for how long. */
const PUNCH = 0.1, PUNCH_SECONDS = 0.3;
/** Gaming-edit follow: the camera locks onto the pointer and chases it hard. A tiny dead zone (CSS px) only
 * soaks up jitter; a stiff, critically damped spring (no overshoot) keeps the pointer about 0.1 s behind centre. */
const DEAD_X = 10, DEAD_Y = 10;
const SPRING = 2 * Math.PI * 2.6;
const PAN_MAX = 1800;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (x: number) => {
  const k = clamp(x, 0, 1);
  return k * k * (3 - 2 * k);
};
/** A quick overshoot when something appears: 1.35 → 1 over `dur` seconds, in pixel-art steps. */
const pop = (age: number, dur = 0.18) => (age < 0 ? 1 : age < dur ? 1.35 - 0.35 * (Math.floor((age / dur) * 4) / 4) : 1);

export class Director {
  private art = makeCanvas(1, 22);
  /** Where the zoomed camera looks on each frame of the cut (CSS px), following the mouse. */
  private track: { from: number; x: Float32Array; y: Float32Array };

  constructor(readonly cut: EditedCut, readonly L: GameLayout, rec: RoundRecord) {
    this.track = followMouse(cut, L, rec);
  }

  /** Compositor options for source frame f. */
  options(f: number): FrameOptions {
    return { cursor: true, scanlines: false, hook: null, callouts: [], hideBand: this.hideBand(f), bare: this.camera(f).z > UNZOOMED, noCard: this.cut.fx.k === 'versus' || this.cut.fx.k === 'run', hideHud: !!HOOKS[this.cut.fx.k] };
  }

  private hideBand(f: number): boolean {
    const fx = this.cut.fx;
    if (fx.k === 'challenge') return f < fx.goF + Math.round(0.9 * FPS);
    if (fx.k === 'message') return !!this.line(f);
    return this.hookAge(f) >= 0 || (fx.k === 'versus' && !!turnCard(fx, f)) || (fx.k === 'clear' && lonelySign(fx, f));
  }

  /** Seconds the opening hook has been up, or -1. A looping video really opens once its blend is over. */
  private hookAge(f: number): number {
    const age = outFrame(this.cut.segments, f) / FPS;
    return HOOKS[this.cut.fx.k] && age < HOOK_SECONDS + this.cut.loopSeconds ? age : -1;
  }

  /** The hidden message on screen at frame f, if any. */
  private line(f: number): MessageLine | null {
    const fx = this.cut.fx;
    if (fx.k !== 'message') return null;
    return fx.lines.find((l) => f >= l.words[0].beginFrame && f < l.until) ?? null;
  }

  /** The ridiculous word the camera is on at frame f: the last one whose zoom has begun. */
  private featured(f: number): Featured | null {
    const fx = this.cut.fx;
    if (fx.k !== 'ridiculous') return null;
    let cur: Featured | null = null;
    for (const w of fx.words) if (f >= w.zoomFrom) cur = w;
    return cur;
  }

  /** Where the camera looks (CSS px) and how close, for source frame f: following the mouse or the full screen (edit.ts). */
  camera(f: number): { z: number; x: number; y: number } {
    const { shots, hits } = this.cut.edit;
    const W = this.L.view.w, H = this.L.view.h;
    const o = outFrame(this.cut.segments, f);
    let i = shots.length - 1;
    while (i > 0 && shots[i].at > o) i--;
    const to = shots[i].follow ? 1 : 0, from = i && shots[i - 1].follow ? 1 : 0;
    const k = shots[i].glide ? from + (to - from) * smooth((o - shots[i].at) / shots[i].glide) : to;
    const p = this.lookAt(f);
    const cam = { z: 1 + (ZOOM - 1) * k, x: W / 2 + (p.x - W / 2) * k, y: H / 2 + (p.y - H / 2) * k };
    // A big word lands: the picture punches towards it and settles.
    const hit = hits.find((h) => o >= h.at && o < h.at + PUNCH_SECONDS * FPS);
    if (hit) {
      const left = 1 - (o - hit.at) / (PUNCH_SECONDS * FPS);
      cam.z *= 1 + PUNCH * left * left;
      if (!k) Object.assign(cam, worldToCss(this.L, hit.x, hit.y));
    }
    return cam;
  }

  private lookAt(f: number): { x: number; y: number } {
    const t = this.track;
    const i = Math.max(0, Math.min(t.x.length - 1, f - t.from));
    return { x: t.x[i], y: t.y[i] };
  }

  /** Draws source frame f (already drawn by `comp`) into `out`, framed and with this video's overlays. */
  render(out: CanvasRenderingContext2D, comp: Compositor, f: number): void {
    const L = this.L, dpr = L.dpr, W = L.view.w, H = L.view.h;
    const cam = this.camera(f);
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.globalAlpha = 1;
    if (cam.z > UNZOOMED) {
      // Smooth scaling: a nearest-neighbour zoom at fractional scales shimmers on video.
      const hw = W / (2 * cam.z), hh = H / (2 * cam.z);
      const cx = clamp(cam.x, hw, W - hw), cy = clamp(cam.y, hh, H - hh);
      out.imageSmoothingEnabled = true;
      out.imageSmoothingQuality = 'high';
      out.drawImage(comp.canvas, (cx - hw) * dpr, (cy - hh) * dpr, 2 * hw * dpr, 2 * hh * dpr, 0, 0, W * dpr, H * dpr);
    } else {
      out.imageSmoothingEnabled = false;
      out.drawImage(comp.canvas, 0, 0);
    }
    out.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (cam.z > UNZOOMED) comp.drawFixed(out, this.hideBand(f));
    this.overlay(out, comp, f, this.cut.fx);
    const age = this.hookAge(f), hook = HOOKS[this.cut.fx.k];
    if (hook && age >= 0) bandTitle(out, L, this.band(), hook.lines, hook.color, 1);
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.globalAlpha = 1;
  }

  private overlay(g: CanvasRenderingContext2D, comp: Compositor, f: number, fx: ShortFx): void {
    switch (fx.k) {
      case 'challenge':
        return this.countdown(g, f, fx);
      case 'ridiculous': {
        const ft = this.featured(f);
        return ft ? this.scoreCard(g, f, ft, ft === fx.words[fx.words.length - 1]) : undefined;
      }
      case 'message': {
        const l = this.line(f);
        return l ? this.sentence(g, comp, f, l) : undefined;
      }
      case 'speedrun':
      case 'run':
        return;
      case 'versus': {
        versusBoard(g, this.L, f, fx, comp.replay.session);
        versusTally(g, this.L, f, fx);
        const t = turnCard(fx, f);
        return t ? bandTitle(g, this.L, this.band(), [t.name], t.color, t.age) : undefined;
      }
      case 'clear':
        return clearBoard(g, this.L, f, fx, comp.replay.session);
      case 'customer':
        return customerBoard(g, this.L, f, fx);
    }
  }

  // ---------- Video 1: the viewers' countdown, in the word band ----------

  private countdown(g: CanvasRenderingContext2D, f: number, fx: Extract<ShortFx, { k: 'challenge' }>): void {
    const B = this.band();
    const t = (f - fx.countStartF) / FPS;
    if (t < 0) return;
    const cx = B.x + B.w / 2, asc = this.L.pixelAscent;
    const left = CHALLENGE_SECONDS - t;
    if (left > 0) {
      drawPanel(g, B, C.gold, DARK);
      rawText(g, 'FIND A WORD BEFORE ME', cx, B.y + 10 + asc * 12, `12px ${PIXEL}`, 'center', C.pasta, SH2, 0);
      const n = Math.ceil(left);
      const s = pop(n - left, 0.2);
      const size = 44;
      const base = B.y + 30 + asc * size;
      g.save();
      g.translate(cx, base - (asc * size) / 2);
      g.scale(s, s);
      rawText(g, String(n), 0, (asc * size) / 2, `${size}px ${PIXEL}`, 'center', n <= 2 ? C.bad : C.gold, SH4, 0);
      g.restore();
      // The time draining away.
      const bar = { x: B.x + 14, y: B.y + B.h - 12, w: B.w - 28, h: 5 };
      g.fillStyle = '#2a2119';
      g.fillRect(bar.x, bar.y, bar.w, bar.h);
      g.fillStyle = n <= 2 ? C.bad : C.gold;
      g.fillRect(bar.x, bar.y, Math.round(bar.w * (left / CHALLENGE_SECONDS)), bar.h);
      return;
    }
    if (t < CHALLENGE_SECONDS + 0.9) {
      drawPanel(g, B, C.gold, DARK);
      const s = pop(-left, 0.2);
      g.save();
      g.translate(cx, B.y + B.h / 2);
      g.scale(s, s);
      rawText(g, "TIME'S UP", 0, -6, `22px ${PIXEL}`, 'center', C.gold, SH3, 0);
      rawText(g, "MY TURN", 0, 6 + asc * 12, `12px ${PIXEL}`, 'center', C.text, SH2, 0);
      g.restore();
    }
  }

  // ---------- Video 2: the score, big ----------

  private scoreCard(g: CanvasRenderingContext2D, f: number, fx: Featured, last: boolean): void {
    const L = this.L, W = L.view.w, H = L.view.h, w = fx.word;
    const d = (f - w.frame) / FPS;
    // The last card stays to the end; earlier ones clear for the play in between.
    if (d < 0 || (!last && d >= CARD)) return;
    // A flash on the serve.
    if (d < 0.15) {
      g.fillStyle = `rgba(255, 240, 208, ${(0.45 * (1 - d / 0.15)).toFixed(3)})`;
      g.fillRect(0, 0, W, H);
    }
    const asc = L.pixelAscent;
    const word = w.word.toUpperCase();
    const aw = pastaWordWidth(word);
    if (this.art.width !== aw) this.art.width = aw;
    const a = this.art.getContext('2d')!;
    a.clearRect(0, 0, aw, 22);
    drawPastaWord(a, word, 0, 0, d, true, 'gold', false);
    // Whole device pixels per art pixel keep the pasta crisp.
    const dpr = L.dpr;
    const ds = Math.max(1, Math.min(Math.floor(5 * dpr), Math.floor(((W - 56) * dpr) / aw)));
    const sc = ds / dpr;
    const wordH = 22 * sc;
    const pts = 44, tag = 13;
    const h = 22 + wordH + 22 + asc * pts + 18 + asc * tag + 22;
    const box: Box = { x: 18, y: Math.round(L.bowlCircle.cy - h / 2), w: W - 36, h: Math.round(h) };
    // Shake as it lands.
    const shake = d < 0.3 ? [[0, 0], [-5, 3], [5, -2], [-3, 2], [2, -1], [0, 0]][Math.floor(d / 0.05)] ?? [0, 0] : [0, 0];
    const s = pop(d, 0.24);
    g.save();
    g.translate(W / 2 + shake[0], box.y + box.h / 2 + shake[1]);
    g.scale(s, s);
    g.translate(-W / 2, -(box.y + box.h / 2));
    drawPanel(g, box, C.gold, DARK);
    let y = box.y + 22;
    g.imageSmoothingEnabled = false;
    g.drawImage(this.art, Math.round(W / 2 - (aw * sc) / 2), Math.round(y), aw * sc, wordH);
    y += wordH + 22 + asc * pts;
    // The points count up, then hold with a gleam.
    const k = clamp((f - fx.countF) / FPS / COUNT_SECONDS, 0, 1);
    const shown = Math.round(w.points * (1 - Math.pow(1 - k, 3)));
    const done = k >= 1;
    const gleam = done && Math.floor(((f - fx.countF) / FPS - COUNT_SECONDS) / 0.15) % 2 === 0;
    g.save();
    g.translate(W / 2, y - (asc * pts) / 2);
    const ps = done ? pop((f - fx.countF) / FPS - COUNT_SECONDS, 0.2) : 1;
    g.scale(ps, ps);
    rawText(g, `+${shown.toLocaleString('en-US')}`, 0, (asc * pts) / 2, `${pts}px ${PIXEL}`, 'center', gleam ? C.text : C.gold, SH4, 0);
    g.restore();
    y += 18 + asc * tag;
    const tags = [`${word.length} LETTERS`, w.tier > 0 ? rarityName(w.tier).toUpperCase() : '', w.comboLevel > 1 ? `HEAT ×${comboMultiplier(w.comboLevel).toFixed(1)}` : '']
      .filter(Boolean).join(' · ');
    rawText(g, tags, W / 2, y, `${tag}px ${PIXEL}`, 'center', w.tier >= 2 ? C.gold : C.good, SH2, 0);
    g.restore();
  }

  // ---------- Video 3: the sentence, word by word ----------

  private sentence(g: CanvasRenderingContext2D, comp: Compositor, f: number, fx: MessageLine): void {
    const B = this.band();
    const s = comp.replay.session;
    const served = fx.words.filter((w) => w.frame <= f);
    const next = fx.words[served.length];
    // The word being dragged right now, as the game shows it while you spell.
    const partial = next && f >= next.beginFrame && s.selecting ? s.currentWord.toUpperCase() : '';
    const tokens: { text: string; color: string; age: number }[] = served.map((w, i) => {
      const age = (f - w.frame) / FPS;
      return { text: w.word.toUpperCase(), color: i === served.length - 1 && age < 0.8 ? C.gold : C.text, age };
    });
    if (partial) tokens.push({ text: partial, color: C.good, age: 99 });
    drawPanel(g, B, served.length === fx.words.length ? C.gold : C.line, DARK);
    if (!tokens.length) return;
    // Largest size at which the sentence so far fits the band (at most three lines). The full sentence decides the
    // size, so the text doesn't shrink as words arrive.
    const all = fx.text.split(' ');
    const asc = this.L.pixelAscent;
    let size = 30, lines: number[][] = [];
    for (; size >= 10; size -= 2) {
      g.font = `${size}px ${PIXEL}`;
      lines = wrap(all, (t) => g.measureText(t).width, B.w - 28);
      if (lines.length <= 3 && lines.length * size * 1.55 <= B.h - 14) break;
    }
    g.font = `${size}px ${PIXEL}`;
    const space = g.measureText(' ').width;
    const lh = size * 1.55;
    const top = B.y + (B.h - lines.length * lh) / 2 + (lh - size) / 2 + asc * size;
    lines.forEach((idx, li) => {
      const widths = idx.map((i) => g.measureText(all[i]).width);
      const lineW = widths.reduce((a, b) => a + b, 0) + space * (idx.length - 1);
      let x = B.x + B.w / 2 - lineW / 2;
      idx.forEach((i, k) => {
        const tok = tokens[i];
        if (tok) {
          // Typed letter by letter while dragged; a pop when served.
          const sc = pop(tok.age, 0.2);
          g.save();
          g.translate(x + widths[k] / 2, top + li * lh - (asc * size) / 2);
          g.scale(sc, sc);
          rawText(g, tok.text, -widths[k] / 2, (asc * size) / 2, `${size}px ${PIXEL}`, 'left', tok.color, size >= 20 ? SH3 : SH2, 0);
          g.restore();
        }
        x += widths[k] + space;
      });
    });
  }

  private band(): Box {
    return this.L.band ?? { x: 12, y: 200, w: this.L.view.w - 24, h: 96 };
  }
}

/**
 * The camera path for a zoomed cut: it starts on the pointer, then chases it with a tiny dead zone (no jitter), a
 * stiff critically damped spring (quick, no overshoot) and a top speed.
 */
function followMouse(cut: ShortCut, L: GameLayout, rec: RoundRecord): { from: number; x: Float32Array; y: Float32Array } {
  const from = cut.segments[0].startF, to = cut.segments[cut.segments.length - 1].endF;
  const n = Math.max(1, to - from + 1);
  const xs = new Float32Array(n), ys = new Float32Array(n);
  const at = (f: number) => {
    const i = Math.max(0, Math.min(rec.totalFrames - 1, f)) * 3;
    return worldToCss(L, rec.cursor[i], rec.cursor[i + 1]);
  };
  const dt = 1 / FPS;
  let { x, y } = at(from);
  let vx = 0, vy = 0;
  const follow = (cam: number, v: number, target: number, dead: number): [number, number] => {
    const off = target - cam;
    const want = Math.abs(off) > dead ? target - Math.sign(off) * dead : cam;
    v += (SPRING * SPRING * (want - cam) - 2 * SPRING * v) * dt;
    v = clamp(v, -PAN_MAX, PAN_MAX);
    return [cam + v * dt, v];
  };
  for (let i = 0; i < n; i++) {
    const p = at(from + i);
    [x, vx] = follow(x, vx, p.x, DEAD_X);
    [y, vy] = follow(y, vy, p.y, DEAD_Y);
    xs[i] = x;
    ys[i] = y;
  }
  return { from, x: xs, y: ys };
}

/** Greedy word wrap: lines as lists of word indices. */
function wrap(words: string[], width: (t: string) => number, max: number): number[][] {
  const lines: number[][] = [];
  let cur: number[] = [];
  for (let i = 0; i < words.length; i++) {
    const next = [...cur, i];
    if (cur.length && width(next.map((k) => words[k]).join(' ')) > max) {
      lines.push(cur);
      cur = [i];
    } else cur = next;
  }
  if (cur.length) lines.push(cur);
  return lines;
}
