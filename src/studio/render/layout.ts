import { HUD_GAP_RATIO, fitGameBowl } from '../../game/engine';
import { BOWL_CX, BOWL_CY, BUFFER_SIZE, RIM_OUTER_RADIUS } from '../../game/rules';
import { GAME_BOTTOM_BLOCK } from '../../ui/GameScreen';

// The recording frame is the real desktop game screen at a 1920×1080 CSS
// viewport. Rather than hard-coding where the HUD sits, we build a hidden copy
// of GameScreen's markup with the same classes, let the game's own stylesheet
// lay it out, and measure it. Text baselines come from zero-height probes, so
// canvas text lands exactly where the browser would put it.

export const VIEW_W = 1920;
export const VIEW_H = 1080;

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
  dpr: number;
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
  ]);
}

/** Measures the game screen at 1920×1080 CSS px. dpr scales it to the output resolution. */
export async function measureGameLayout(dpr: number): Promise<GameLayout> {
  const key = String(dpr);
  if (cache?.key === key) return cache.layout;
  await ensureFonts();
  const { device, css } = fitGameBowl(VIEW_W, VIEW_H, dpr, GAME_BOTTOM_BLOCK);
  const panelW = Math.min(Math.max(css * 0.9, 420), VIEW_W - 16, 600);

  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = `position:fixed;left:-${VIEW_W * 3}px;top:0;width:${VIEW_W}px;height:${VIEW_H}px;visibility:hidden;pointer-events:none;contain:strict;`;
  // Three identical copies of the screen, differing only in the line under the HUD.
  const screen = (belowInner: string, main: boolean) => `
    <div class="screen game"${main ? '' : ' style="visibility:hidden"'}>
      <div class="corner left"${main ? ' data-m="cornerLeft"' : ''}><button class="btn btn-icon"${main ? ' data-m="btnLeft"' : ''}>${ICON_PAUSE}</button></div>
      <div class="corner right"${main ? ' data-m="cornerRight"' : ''}><button class="btn btn-icon"${main ? ' data-m="btnRight"' : ''}>${ICON_SOUND}</button></div>
      <div class="bowl-wrap"${main ? ' data-m="bowl"' : ''} style="width:${css}px;height:${css}px"><canvas class="pixel" style="width:${css}px;height:${css}px"></canvas></div>
      <div class="panel hudbar heat0"${main ? ' data-m="hud"' : ''} style="width:${panelW}px;margin-top:${Math.round(css * HUD_GAP_RATIO)}px">
        <div class="cell"><div class="label"${main ? ' data-m="scoreLabel"' : ''}>Score${PROBE}</div><div class="val"${main ? ' data-m="scoreVal"' : ''}>0${PROBE}</div></div>
        <div class="cell time"><div class="label"${main ? ' data-m="timeLabel"' : ''}>Time${PROBE}</div><div class="val"${main ? ' data-m="timeVal"' : ''}>1:30${PROBE}</div></div>
        <div class="cell heatbox">
          <div class="label"><span${main ? ' data-m="flame"' : ''}>${ICON_FLAME}</span><span${main ? ' data-m="heatLabel"' : ''}> Heat${PROBE}</span></div>
          <div class="heat-mult l0"${main ? ' data-m="heatMult"' : ''}>×1.0${PROBE}</div>
          <div class="heat">${[1, 2, 3, 4, 5].map((i) => `<i${main ? ` data-m="pip${i}"` : ''}></i>`).join('')}</div>
          <div class="drain"${main ? ' data-m="drain"' : ''}><b></b></div>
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
      dpr, device, css, bowl,
      bowlCircle: { cx: bowl.x + (bowl.w * BOWL_CX) / BUFFER_SIZE, cy: bowl.y + (bowl.h * BOWL_CY) / BUFFER_SIZE, r: (bowl.w * RIM_OUTER_RADIUS) / BUFFER_SIZE },
      cornerLeft: box('cornerLeft'), cornerRight: box('cornerRight'), btnLeft: box('btnLeft'), btnRight: box('btnRight'),
      hud: box('hud'),
      scoreLabel: slot('scoreLabel'), scoreVal: slot('scoreVal'), timeLabel: slot('timeLabel'), timeVal: slot('timeVal'),
      heatLabel: slot('heatLabel'), flame: rel((el('flame').firstElementChild as Element).getBoundingClientRect()), heatMult: slot('heatMult'),
      pips: [1, 2, 3, 4, 5].map((i) => box(`pip${i}`)),
      drain: box('drain'),
      below: rel((el('word').parentElement as HTMLElement).getBoundingClientRect()),
      word: slot('word'), potential: slot('potential'), feedback: slot('feedback'), hint: slot('hint'),
      pixelAscent: (m.fontBoundingBoxAscent ?? 100) / 100,
      pixelDescent: (m.fontBoundingBoxDescent ?? 0) / 100,
    };
    cache = { key, layout };
    return layout;
  } finally {
    host.remove();
  }
}

/** World (bowl) coordinates → CSS px in the recording frame. */
export function worldToCss(L: GameLayout, x: number, y: number): { x: number; y: number } {
  return { x: L.bowl.x + ((x + BOWL_CX) / BUFFER_SIZE) * L.bowl.w, y: L.bowl.y + ((y + BOWL_CY) / BUFFER_SIZE) * L.bowl.h };
}
