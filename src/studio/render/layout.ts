import { HUD_GAP_RATIO, bowlScale, fitGameBowl } from '../../game/engine';
import { BOWL_CX, BOWL_CY, BUFFER_SIZE, RIM_OUTER_RADIUS } from '../../game/rules';
import { GAME_BOTTOM_BLOCK, runFit } from '../../ui/GameScreen';

// The landscape recording frame is the real desktop game screen at a 1920×1080
// CSS viewport. Rather than hard-coding where the HUD sits, we build a hidden
// copy of GameScreen's markup with the same classes, let the game's own
// stylesheet lay it out, and measure it. Text baselines come from zero-height
// probes, so canvas text lands exactly where the browser would put it.
//
// The vertical frame (9:16, for TikTok, Reels and Shorts) is a 540×960 CSS
// view at 2× or more. It reuses the measured HUD, enlarged, but arranges the
// screen for a phone: the HUD under the platform's top overlay, a band where
// each word is shown large, the bowl as wide as the frame, and a clear band at
// the bottom for the platform's caption.
//
// A full speedrun is recorded as the game itself looks in a 540×960 window: the same screen, timer included, only
// moved up a little so the platform's caption covers less of it.

export const VIEW_W = 1920;
export const VIEW_H = 1080;
const LANDSCAPE_W = VIEW_W, LANDSCAPE_H = VIEW_H;

export type FrameKind = 'landscape' | 'vertical';

/** Vertical view, CSS px. Output is 1080×1920 at dpr 2 and 1440×2560 at dpr 8/3. */
export const VERTICAL_W = 540;
export const VERTICAL_H = 960;
/** Kept clear at the bottom for the platform caption (380 px of a 1080×1920 frame). */
export const VERTICAL_CAPTION = 190;
/** Under the platform's top overlay (tabs, search). */
const VERTICAL_TOP = 66;
/** Height of the word band between the HUD and the bowl. */
const VERTICAL_BAND = 96;
/** Gap between the HUD and the word band, which holds the small site address (compositor's drawWatermark). */
const VERTICAL_MARK_GAP = 26;
/** The address's baseline sits this far above the word band. */
export const VERTICAL_MARK_BELOW = 8;
/** Largest vertical bowl: the rim (174 art px) then spans 97% of the frame width. */
const VERTICAL_BOWL_CSS = 564;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextSlot {
  box: Box;
  baseline: number;
  font: string;
  letterSpacing: number;
}

export interface GameLayout {
  frame: FrameKind;
  /** The frame in CSS px (the output is this times dpr). */
  view: { w: number; h: number };
  dpr: number;
  /** Speedrun mode: the timer (its bottom left corner and font size), and the label at the top. */
  run: { x: number; y: number; size: number; status: TextSlot } | null;
  /** Corner buttons (pause, sound) are drawn: landscape only, as on the desktop screen. */
  buttons: boolean;
  /** HUD enlargement (icon pixel size scales with it). */
  ui: number;
  /** Vertical only: the band between the HUD and the bowl where the current and last word are shown large. */
  band: Box | null;
  /** Vertical only: the clear caption band at the bottom. */
  caption: Box | null;
  device: number; // device px per art px for the bowl
  css: number; // bowl size in CSS px
  bowl: Box; // bowl-wrap
  bowlCircle: { cx: number; cy: number; r: number };
  cornerLeft: Box;
  cornerRight: Box;
  btnLeft: Box;
  btnRight: Box;
  hud: Box;
  scoreLabel: TextSlot;
  scoreVal: TextSlot;
  timeLabel: TextSlot;
  timeVal: TextSlot;
  heatLabel: TextSlot; // the " Heat" text after the flame
  flame: Box;
  heatMult: TextSlot;
  pips: Box[];
  drain: Box;
  below: Box;
  word: TextSlot;
  potential: TextSlot;
  feedback: TextSlot;
  hint: TextSlot;
  /** Line metrics for the pixel font (ascent/descent per px of font size). */
  pixelAscent: number;
  pixelDescent: number;
}

/** For parts a layout doesn't have. */
const NONE: Box = { x: -100, y: -100, w: 0, h: 0 };
const ICON_PAUSE = '<svg width="15" height="21"></svg>';
const ICON_SOUND = '<svg width="24" height="21"></svg>';
const ICON_FLAME = '<svg width="14" height="18" style="display:inline-block;vertical-align:middle"></svg>';
const PROBE = '<span data-probe style="display:inline-block;width:0;height:0;vertical-align:baseline"></span>';

let cache: { key: string; layout: GameLayout } | null = null;

export async function ensureFonts(): Promise<void> {
  await Promise.all([
    document.fonts.load('20px "Press Start 2P"'),
    document.fonts.load('13px "Pixelify Sans"'),
    document.fonts.load('600 13px "Pixelify Sans"'),
    document.fonts.load('bold 64px "Soup Timer"', '0123456789.:'),
    document.fonts.load('13px "Soup Glyphs"', '25Z'),
    document.fonts.load('600 13px "Soup Glyphs"', '25Z'),
  ]);
}

/** Measures the game screen (1920×1080 CSS px, or the 540×960 vertical view). dpr scales it to the output resolution. */
export async function measureGameLayout(dpr: number, frame: FrameKind = 'landscape', run = false): Promise<GameLayout> {
  const key = `${frame}:${dpr}:${run}`;
  if (cache?.key === key) return cache.layout;
  await ensureFonts();
  const vertical = frame === 'vertical';
  const VIEW_W = vertical ? VERTICAL_W : LANDSCAPE_W, VIEW_H = vertical ? VERTICAL_H : LANDSCAPE_H;
  const game = run ? runFit({ w: VIEW_W, h: VIEW_H, dpr, coarsePointer: false }) : null;
  const timerTop = game?.timer.style.top ?? 0;
  const lift = game ? Math.max(0, timerTop - VERTICAL_TOP) : 0;
  const { device, css } = game ?? (vertical
    ? { device: Math.round((VERTICAL_BOWL_CSS * dpr) / BUFFER_SIZE), css: VERTICAL_BOWL_CSS }
    : fitGameBowl(VIEW_W, VIEW_H, dpr, GAME_BOTTOM_BLOCK));
  // The vertical HUD is measured at its narrowest and then enlarged to the frame width.
  const panelW = game ? game.panelW : vertical ? 420 : Math.min(Math.max(css * 0.9, 420), VIEW_W - 16, 600);

  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = `position:fixed;left:-${VIEW_W * 3}px;top:0;width:${VIEW_W}px;height:${VIEW_H}px;visibility:hidden;pointer-events:none;contain:strict;`;
  // Three identical copies of the screen, differing only in the line under the HUD.
  const screen = (belowInner: string, main: boolean) => `
    <div class="screen game" style="${main ? '' : 'visibility:hidden;'}${game ? `justify-content:flex-start;padding-top:${game.top - lift}px` : ''}">
      <div class="corner left"${main ? ' data-m="cornerLeft"' : ''}><button class="btn btn-icon"${main ? ' data-m="btnLeft"' : ''}>${ICON_PAUSE}</button></div>
      <div class="corner right"${main ? ' data-m="cornerRight"' : ''}><button class="btn btn-icon"${main ? ' data-m="btnRight"' : ''}>${ICON_SOUND}</button></div>
      ${run ? `<div class="bowl-status"><span${main ? ' data-m="status"' : ''}>Speedrun${PROBE}</span></div>` : ''}
      <div class="bowl-wrap"${main ? ' data-m="bowl"' : ''} style="width:${css}px;height:${css}px"><canvas class="pixel" style="width:${css}px;height:${css}px"></canvas></div>
      <div class="panel hudbar ${run ? 'run' : 'heat0'}"${main ? ' data-m="hud"' : ''} style="width:${panelW}px;margin-top:${Math.round(css * HUD_GAP_RATIO)}px">
        <div class="cell"><div class="label"${main ? ' data-m="scoreLabel"' : ''}>${run ? 'Words' : 'Score'}${PROBE}</div><div class="val"${main ? ' data-m="scoreVal"' : ''}>0${PROBE}</div></div>
        <div class="cell time"><div class="label"${main ? ' data-m="timeLabel"' : ''}>${run ? 'Letters left' : 'Time'}${PROBE}</div><div class="val"${main ? ' data-m="timeVal"' : ''}>1:30${PROBE}</div></div>
        <div class="cell heatbox">${run ? `
          <div class="label"${main ? ' data-m="heatLabel"' : ''}>Best${PROBE}</div>
          <div class="val"${main ? ' data-m="heatMult"' : ''}>–${PROBE}</div>` : `
          <div class="label"><span${main ? ' data-m="flame"' : ''}>${ICON_FLAME}</span><span${main ? ' data-m="heatLabel"' : ''}> Heat${PROBE}</span></div>
          <div class="heat-mult l0"${main ? ' data-m="heatMult"' : ''}>×1.0${PROBE}</div>
          <div class="heat">${[1, 2, 3, 4, 5].map((i) => `<i${main ? ` data-m="pip${i}"` : ''}></i>`).join('')}</div>
          <div class="drain"${main ? ' data-m="drain"' : ''}><b></b></div>`}
        </div>
      </div>
      <div class="below" style="width:${panelW}px">${belowInner}</div>
    </div>`;
  host.innerHTML =
    screen(`<div class="word" data-m="word">WORD${PROBE}</div><div class="potential" data-m="potential">+60${PROBE}</div>`, true) +
    screen(`<div class="feedback big good" data-m="feedback">WORD +60${PROBE}</div>`, false) +
    screen(`<div class="label hint" data-m="hint">Press${PROBE}</div>`, false);
  document.body.appendChild(host);
  try {
    const origin = host.getBoundingClientRect();
    const rel = (r: DOMRect): Box => ({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height });
    const el = (k: string) => host.querySelector(`[data-m="${k}"]`) as HTMLElement;
    const box = (k: string) => rel(el(k).getBoundingClientRect());
    const slot = (k: string): TextSlot => {
      const e = el(k);
      const cs = getComputedStyle(e);
      const probe = e.querySelector('[data-probe]') as HTMLElement;
      const ls = parseFloat(cs.letterSpacing);
      return {
        box: rel(e.getBoundingClientRect()),
        baseline: probe.getBoundingClientRect().top - origin.top,
        font: `${cs.fontWeight === '400' || cs.fontWeight === 'normal' ? '' : cs.fontWeight + ' '}${cs.fontSize} ${cs.fontFamily}`,
        letterSpacing: Number.isFinite(ls) ? ls : 0,
      };
    };
    const bowl = box('bowl');
    const probeCtx = document.createElement('canvas').getContext('2d')!;
    probeCtx.font = '100px "Press Start 2P"';
    const m = probeCtx.measureText('Hg');
    const layout: GameLayout = {
      frame, view: { w: VIEW_W, h: VIEW_H },
      run: game && { x: game.timer.style.left, y: timerTop - lift + game.timer.size * 1.15, size: game.timer.size, status: slot('status') }, buttons: true, ui: 1, band: null, caption: null,
      dpr, device, css, bowl,
      bowlCircle: { cx: bowl.x + (bowl.w * BOWL_CX) / BUFFER_SIZE, cy: bowl.y + (bowl.h * BOWL_CY) / BUFFER_SIZE, r: (bowl.w * RIM_OUTER_RADIUS) / BUFFER_SIZE },
      cornerLeft: box('cornerLeft'), cornerRight: box('cornerRight'), btnLeft: box('btnLeft'), btnRight: box('btnRight'),
      hud: box('hud'),
      scoreLabel: slot('scoreLabel'), scoreVal: slot('scoreVal'), timeLabel: slot('timeLabel'), timeVal: slot('timeVal'),
      heatLabel: slot('heatLabel'), flame: run ? NONE : rel((el('flame').firstElementChild as Element).getBoundingClientRect()), heatMult: slot('heatMult'),
      pips: run ? [] : [1, 2, 3, 4, 5].map((i) => box(`pip${i}`)),
      drain: run ? NONE : box('drain'),
      below: rel((el('word').parentElement as HTMLElement).getBoundingClientRect()),
      word: slot('word'), potential: slot('potential'), feedback: slot('feedback'), hint: slot('hint'),
      pixelAscent: (m.fontBoundingBoxAscent ?? 100) / 100,
      pixelDescent: (m.fontBoundingBoxDescent ?? 0) / 100,
    };
    const out = vertical && !run ? arrangeVertical(layout) : layout;
    cache = { key, layout: out };
    return out;
  } finally {
    host.remove();
  }
}


/**
 * Rearranges a layout measured in the vertical view for a phone screen, top to bottom: the platform's top overlay,
 * the HUD (enlarged to the frame width), the site address, the word band, the bowl (rim nearly edge to edge) and the
 * caption band.
 */
function arrangeVertical(m: GameLayout): GameLayout {
  const W = VERTICAL_W, H = VERTICAL_H;
  const k = Math.min((W - 24) / m.hud.w, 1.1);
  const hx = (W - m.hud.w * k) / 2, hy = VERTICAL_TOP;
  const px = (x: number) => hx + (x - m.hud.x) * k;
  const py = (y: number) => hy + (y - m.hud.y) * k;
  const box = (b: Box): Box => ({ x: px(b.x), y: py(b.y), w: b.w * k, h: b.h * k });
  const slot = (s: TextSlot): TextSlot => ({
    box: box(s.box), baseline: py(s.baseline), letterSpacing: s.letterSpacing * k,
    font: s.font.replace(/([\d.]+)px/, (_, n: string) => `${Math.round(Number(n) * k * 10) / 10}px`),
  });
  const hud = box(m.hud);
  const band: Box = { x: 12, y: hud.y + hud.h + VERTICAL_MARK_GAP, w: W - 24, h: VERTICAL_BAND };
  // The bowl fills what is left down to the caption band, rim nearly edge to edge. Like the game on a phone, the
  // scale may be fractional when whole pixels would shrink it noticeably.
  const rimTop = band.y + band.h + 4;
  const rimH = H - VERTICAL_CAPTION - rimTop;
  const { device, css } = bowlScale(Math.min(VERTICAL_BOWL_CSS, (rimH * BUFFER_SIZE) / (2 * RIM_OUTER_RADIUS)), m.dpr);
  const art = css / BUFFER_SIZE;
  const bowl: Box = { x: (W - css) / 2, y: rimTop - (BOWL_CY - RIM_OUTER_RADIUS) * art, w: css, h: css };
  return {
    ...m,
    buttons: false, ui: k, band, caption: { x: 0, y: H - VERTICAL_CAPTION, w: W, h: VERTICAL_CAPTION },
    device, css, bowl,
    bowlCircle: { cx: bowl.x + (bowl.w * BOWL_CX) / BUFFER_SIZE, cy: bowl.y + (bowl.h * BOWL_CY) / BUFFER_SIZE, r: (bowl.w * RIM_OUTER_RADIUS) / BUFFER_SIZE },
    cornerLeft: NONE, cornerRight: NONE, btnLeft: NONE, btnRight: NONE,
    hud,
    scoreLabel: slot(m.scoreLabel), scoreVal: slot(m.scoreVal), timeLabel: slot(m.timeLabel), timeVal: slot(m.timeVal),
    heatLabel: slot(m.heatLabel), flame: box(m.flame), heatMult: slot(m.heatMult),
    pips: m.pips.map(box), drain: box(m.drain),
    below: band,
  };
}

/** World (bowl) coordinates → CSS px in the recording frame. */
export function worldToCss(L: GameLayout, x: number, y: number): { x: number; y: number } {
  return { x: L.bowl.x + ((x + BOWL_CX) / BUFFER_SIZE) * L.bowl.w, y: L.bowl.y + ((y + BOWL_CY) / BUFFER_SIZE) * L.bowl.h };
}
