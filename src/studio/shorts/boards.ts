import { LETTER_COUNT } from '../../game/rules';
import type { GameSession } from '../../game/session';
import { C, drawPanel, rawText } from '../render/hud';
import type { Box, GameLayout } from '../render/layout';
import { fmtTime } from '../../ui/hudModel';
import { FPS } from '../sim';
import { patienceLeft, type Customer, type ShortFx } from './plan';

// What takes the place of the HUD in the videos that tell a story instead of showing a score: the three players side
// by side, the letters left in the bowl, or a customer losing patience. Also their hook, shown in the word band as the
// video opens, and their ending, over the bowl.

type Fx<K extends ShortFx['k']> = Extract<ShortFx, { k: K }>;

const PIXEL = '"Press Start 2P", monospace';
const SH2: [number, number][] = [[2, 2], [-2, 2], [2, -2], [-2, -2]];
const SH4: [number, number][] = [[4, 4], [-3, 3], [3, -3], [-3, -3]];
const BOARD = '#100d09';
const TRACK = '#2a2119';
const PAPER = '#f7e8c4', INK = '#3a2416';
const PLAYER_COLORS = [C.good, C.gold, C.bad];
const num = (n: number) => n.toLocaleString('en-US');
/** A quick overshoot when something appears, in pixel-art steps. */
const pop = (age: number, dur = 0.2) => (age < dur ? 1.35 - 0.35 * (Math.floor((Math.max(0, age) / dur) * 4) / 4) : 1);

/** Text centred on (x, y), no wider than `max`, at most `size` px. */
function label(g: CanvasRenderingContext2D, L: GameLayout, s: string, x: number, y: number, size: number, max: number, color: string, shadows = SH2, scale = 1): void {
  g.font = `${size}px ${PIXEL}`;
  const px = Math.max(7, Math.min(size, Math.floor((size * max) / Math.max(1, g.measureText(s).width))));
  g.save();
  g.translate(x, y);
  g.scale(scale, scale);
  rawText(g, s, 0, (L.pixelAscent * px) / 2, `${px}px ${PIXEL}`, 'center', color, shadows, 0);
  g.restore();
}

/** In the HUD's place (which these videos leave out), as wide as the word band. */
function board(g: CanvasRenderingContext2D, L: GameLayout, line: string): Box {
  const b = { x: L.band?.x ?? L.hud.x, y: L.hud.y, w: L.band?.w ?? L.hud.w, h: L.hud.h };
  drawPanel(g, b, line, BOARD);
  return b;
}

/** A panel across the middle of the bowl, popping in. `draw` gets its box. */
function stamp(g: CanvasRenderingContext2D, L: GameLayout, age: number, h: number, line: string, draw: (b: Box) => void): void {
  const b: Box = { x: 26, y: Math.round(L.bowlCircle.cy - h / 2), w: L.view.w - 52, h };
  const s = pop(age, 0.24);
  g.save();
  g.translate(L.view.w / 2, b.y + h / 2);
  g.scale(s, s);
  g.translate(-L.view.w / 2, -(b.y + h / 2));
  drawPanel(g, b, line, BOARD);
  draw(b);
  g.restore();
}

/** Big words in the word band: the hook, or who is up next. */
export function bandTitle(g: CanvasRenderingContext2D, L: GameLayout, B: Box, lines: [string, string?], color: string, age: number): void {
  drawPanel(g, B, color, 'rgba(16, 13, 9, 0.94)');
  const cx = B.x + B.w / 2, scale = pop(age);
  if (!lines[1]) return label(g, L, lines[0], cx, B.y + B.h / 2, 34, B.w - 36, color, SH4, scale);
  label(g, L, lines[0], cx, B.y + B.h * 0.33, 24, B.w - 30, C.text, SH2, scale);
  label(g, L, lines[1], cx, B.y + B.h * 0.7, 24, B.w - 30, color, SH2, scale);
}

// ---------- Noob vs Pro vs Inhuman ----------

const turnAt = (fx: Fx<'versus'>, f: number) => fx.turns.reduce((n, t, i) => (f >= t.from ? i : n), 0);

/** The player whose name card is up, if any (the first turn has the hook instead). */
export function turnCard(fx: Fx<'versus'>, f: number): { name: string; color: string; age: number } | null {
  const i = turnAt(fx, f), age = (f - fx.turns[i].from) / FPS;
  return i > 0 && age >= 0 && age < 0.9 ? { name: fx.turns[i].name, color: PLAYER_COLORS[i], age } : null;
}

export function versusBoard(g: CanvasRenderingContext2D, L: GameLayout, f: number, fx: Fx<'versus'>, s: GameSession): void {
  const now = turnAt(fx, f), b = board(g, L, PLAYER_COLORS[now]), w = b.w / 3;
  fx.turns.forEach((t, i) => {
    const x = b.x + w * i, cx = x + w / 2, on = i === now;
    if (on) {
      g.fillStyle = 'rgba(255, 240, 208, 0.1)';
      g.fillRect(x, b.y, w, b.h);
      g.fillStyle = PLAYER_COLORS[i];
      g.fillRect(x, b.y + b.h - 4, w, 4);
    }
    g.globalAlpha = i > now ? 0.45 : 1;
    label(g, L, t.name, cx, b.y + b.h * 0.22, 14, w - 16, PLAYER_COLORS[i]);
    label(g, L, i > now ? '?' : num(on ? s.score : t.score), cx, b.y + b.h * 0.54, 22, w - 18, C.text);
    if (on) label(g, L, fmtTime(Math.ceil(s.timeLeft)), cx, b.y + b.h * 0.82, 10, w, C.muted);
    g.globalAlpha = 1;
  });
}

export function versusTally(g: CanvasRenderingContext2D, L: GameLayout, f: number, fx: Fx<'versus'>): void {
  const age = (f - fx.tallyF) / FPS;
  if (age < 0) return;
  const top = fx.turns[2].score;
  stamp(g, L, age, 300, C.gold, (b) => {
    fx.turns.forEach((t, i) => {
      const since = age - 0.1 - i * 0.4;
      if (since < 0) return;
      const y = b.y + 22 + i * 90, big = i === 2;
      label(g, L, t.name, b.x + b.w * 0.27, y + 22, big ? 22 : 18, b.w * 0.46, PLAYER_COLORS[i], SH2, pop(since));
      label(g, L, num(t.score), b.x + b.w * 0.74, y + 22, big ? 30 : 22, b.w * 0.42, big ? C.gold : C.text, SH2, pop(since));
      // How the scores really compare.
      const full = b.w - 40;
      g.fillStyle = TRACK;
      g.fillRect(b.x + 20, y + 50, full, 14);
      g.fillStyle = PLAYER_COLORS[i];
      g.fillRect(b.x + 20, y + 50, Math.max(4, Math.round((full * t.score * Math.min(1, since / 0.5)) / top)), 14);
    });
  });
}

// ---------- Clear the Bowl ----------

export function clearBoard(g: CanvasRenderingContext2D, L: GameLayout, f: number, fx: Fx<'clear'>, s: GameSession): void {
  const left = s.world.bodies.length, few = left <= 10;
  const color = !left ? C.good : few ? C.bad : C.gold;
  const b = board(g, L, color);
  const served = s.found[s.found.length - 1];
  label(g, L, 'LETTERS LEFT', b.x + b.w * 0.33, b.y + b.h * 0.42, 19, b.w * 0.58, C.text);
  label(g, L, String(left), b.x + b.w * 0.81, b.y + b.h * 0.42, 50, b.w * 0.3, color, SH4, served ? pop(s.elapsed - served.t) : 1);
  const bar = { x: b.x + 14, y: b.y + b.h - 18, w: b.w - 28, h: 9 };
  g.fillStyle = TRACK;
  g.fillRect(bar.x, bar.y, bar.w, bar.h);
  g.fillStyle = color;
  g.fillRect(bar.x, bar.y, Math.round((bar.w * left) / LETTER_COUNT), bar.h);
  const age = (f - fx.last.frame) / FPS - (fx.left ? 1 : 0.5);
  if (age < 0) return;
  // A lonely letter stays in view: its sign goes in the word band instead.
  if (fx.left && L.band) bandTitle(g, L, L.band, ['ONE LETTER LEFT', 'SO CLOSE'], C.bad, age);
  else {
    stamp(g, L, age, 130, C.good, (p) => {
      label(g, L, 'BOWL CLEARED', L.view.w / 2, p.y + 46, 32, p.w - 40, C.good, SH4);
      label(g, L, `${LETTER_COUNT} LETTERS · ${s.found.length} WORDS`, L.view.w / 2, p.y + 95, 15, p.w - 40, C.text);
    });
  }
}

/** The sign for a lonely last letter is up. */
export const lonelySign = (fx: Fx<'clear'>, f: number) => fx.left > 0 && (f - fx.last.frame) / FPS >= 1;

// ---------- Angry Customer ----------

export function customerBoard(g: CanvasRenderingContext2D, L: GameLayout, f: number, fx: Fx<'customer'>): void {
  const c = fx.customers.find((x) => f >= x.from && f < x.until);
  if (!c) {
    const b = board(g, L, C.gold);
    label(g, L, '2X POINTS', b.x + b.w / 2, b.y + b.h * 0.38, 32, b.w - 40, C.gold, SH4);
    label(g, L, 'NEXT CUSTOMER COMING', b.x + b.w / 2, b.y + b.h * 0.76, 13, b.w - 40, C.text);
    return;
  }
  const served = f >= c.served.frame, happy = c.won && served, gone = !c.won && f >= c.deadline;
  const stop = happy ? c.served.frame : c.deadline;
  const left = Math.max(0, (c.deadline - Math.min(f, stop)) / (c.deadline - c.from));
  const mood = happy ? -1 : left > 0.7 ? 0 : left > 0.4 ? 1 : left > 0.15 ? 2 : 3;
  const color = happy || mood === 0 ? C.good : mood === 1 ? C.gold : C.bad;
  const b = board(g, L, color);
  const size = Math.floor((b.h - 8) / 16), t = f / FPS;
  const shake = mood >= 2 && !gone ? [0, 1, 0, -1][Math.floor(t * (mood === 3 ? 24 : 12)) % 4] * (mood - 1) : 0;
  const faceW = size * 16;
  // Walking out: the face slides off the panel.
  const walk = gone ? Math.floor(Math.max(0, (f - c.deadline) / FPS - 0.35) * 40) * 4 : 0;
  g.save();
  g.beginPath();
  g.rect(b.x, b.y, faceW + 16, b.h);
  g.clip();
  drawFace(g, b.x + 8 + shake - walk, b.y + Math.round((b.h - faceW) / 2), size, mood, t);
  g.restore();

  // The ticket, pinned beside the face.
  const x = b.x + faceW + 20, tw = 150, th = b.h - 36;
  g.fillStyle = PAPER;
  g.fillRect(x, b.y + 8, tw, th);
  for (let k = 0; k < tw; k += 10) g.fillRect(x + k, b.y + 8 + th, 5, 4);
  label(g, L, 'ORDER', x + tw / 2, b.y + 8 + th * 0.22, 9, tw, INK, []);
  label(g, L, c.order, x + tw / 2, b.y + 8 + th * 0.64, 27, tw - 12, INK, []);

  // What the customer has to say about it.
  const lines = speech(c, f, left), sx = x + tw + 12, sw = b.x + b.w - sx - 10;
  lines.forEach((l, i) => label(g, L, l, sx + sw / 2, b.y + 8 + th * (lines.length === 1 ? 0.5 : 0.3 + i * 0.42), 16, sw, color));

  const bar = { x, y: b.y + b.h - 16, w: b.x + b.w - 12 - x, h: 9 };
  g.fillStyle = TRACK;
  g.fillRect(bar.x, bar.y, bar.w, bar.h);
  g.fillStyle = color;
  g.fillRect(bar.x, bar.y, left > 0 ? Math.max(2, Math.round(bar.w * left)) : 0, bar.h);

  const end = c.won ? c.served.frame + Math.round(0.2 * FPS) : c.served.frame + Math.round(0.35 * FPS);
  if (f < end) return;
  stamp(g, L, (f - end) / FPS, 130, c.won ? C.good : C.bad, (p) => {
    label(g, L, c.won ? 'ORDER SERVED' : 'TOO LATE', L.view.w / 2, p.y + 46, 32, p.w - 40, c.won ? C.good : C.bad, SH4);
    label(g, L, c.won ? `${patienceLeft(c)} SECONDS TO SPARE` : 'THE CUSTOMER LEFT', L.view.w / 2, p.y + 95, 16, p.w - 40, C.text);
  });
}

function speech(c: Customer, f: number, left: number): string[] {
  if (c.won && f >= c.served.frame) return ['FINALLY!'];
  if (!c.won && f >= c.deadline) return ["I'M", 'LEAVING!'];
  const wrong = c.wrong.filter((w) => w.frame <= f), last = wrong[wrong.length - 1];
  if (last && f - last.frame < 1.8 * FPS) return [`${last.word.toUpperCase()}?!`, wrong.length > 1 ? `I SAID ${c.order}!` : `I WANTED ${c.order}`];
  return left > 0.7 ? [`ONE ${c.order},`, 'PLEASE'] : left > 0.4 ? ["I'M", 'WAITING'] : left > 0.15 ? ['HOW HARD', 'CAN IT BE?'] : [`${c.order}!!!`, 'NOW!!!'];
}

/** A 16×16 pixel-art customer. Mood: -1 delighted, 0 fine, 1 annoyed, 2 angry, 3 boiling over. */
function drawFace(g: CanvasRenderingContext2D, x: number, y: number, s: number, mood: number, t: number): void {
  const px = (c: string, a: number, b: number, w = 1, h = 1) => {
    g.fillStyle = c;
    g.fillRect(x + a * s, y + b * s, w * s, h * s);
  };
  const skin = mood < 1 ? '#f0b98a' : ['', '#f0a878', '#e8835c', '#dc4f38'][mood];
  const dark = mood < 2 ? '#c98a5e' : '#a83a28';
  // Head and ears, hair, collar.
  px(skin, 4, 2, 8, 12);
  px(skin, 3, 3, 10, 10);
  px(dark, 2, 7, 1, 3);
  px(dark, 13, 7, 1, 3);
  px('#4a2c1a', 4, 1, 8, 2);
  px('#4a2c1a', 3, 2, 2, 3);
  px('#4a2c1a', 11, 2, 2, 3);
  px('#f7f0dc', 4, 14, 8, 2);
  px('#b5352a', 7, 14, 2, 2);
  // Eyes, and brows that close in.
  if (mood < 0) {
    for (const a of [5, 9]) {
      px('#23140c', a, 7, 2);
      px('#23140c', a === 5 ? 4 : 11, 8);
    }
  } else {
    for (const a of [5, 9]) {
      px('#ffffff', a, 7, 2, 2);
      px('#23140c', a === 5 ? 6 : 9, 7, 1, 2);
    }
  }
  const brow = Math.max(0, mood);
  px('#4a2c1a', 4, brow > 1 ? 4 : 5, 2);
  px('#4a2c1a', 10, brow > 1 ? 4 : 5, 2);
  px('#4a2c1a', 6, brow > 0 ? 6 : 5);
  px('#4a2c1a', 9, brow > 0 ? 6 : 5);
  if (brow > 1) {
    px('#4a2c1a', 5, 5, 2);
    px('#4a2c1a', 9, 5, 2);
  }
  // Nose and mouth.
  px(dark, 7, 9, 2);
  if (mood <= 0) {
    px('#7a2418', 6, 12, 4);
    px('#7a2418', 5, 11);
    px('#7a2418', 10, 11);
  } else if (mood === 1) px('#7a2418', 6, 12, 4);
  else {
    px('#5c130c', 5, 11, 6, 2);
    px('#ffffff', 6, 11, 4);
    if (mood === 2) px('#5c130c', 5, 13);
    if (mood === 2) px('#5c130c', 10, 13);
    else px('#5c130c', 5, 12, 6, 2);
  }
  // Steam.
  if (mood === 3) {
    const k = Math.floor(t * 10) % 3;
    px('#fff0d0', 1 - (k > 1 ? 1 : 0), 5 - k, 1 + (k > 0 ? 1 : 0), 1);
    px('#fff0d0', 14, 5 - k, 1 + (k > 0 ? 1 : 0), 1);
    px('#fff0d0', 0, 3 - k);
    px('#fff0d0', 15, 3 - k);
  }
}
