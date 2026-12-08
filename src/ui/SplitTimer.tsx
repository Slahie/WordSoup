import { forwardRef, type CSSProperties } from 'react';
import { splitTime } from '../game/speedrun';

// The speedrun clock, drawn the way LiveSplit draws its timer: Century Gothic Bold (or a close open match where that
// isn't installed), hundredths at 70% size, and the "ahead" green with its light-to-dark gradient on black.

/** LiveSplit's rgb(41, 204, 84), lightened for the top of the digits and darkened for the bottom as its timer does. */
export const TIMER_GREEN = ['#99ffb4', '#21a343'] as const;
export const TIMER_FONT = `'Century Gothic', 'Soup Timer', sans-serif`;
export const DECIMALS_SIZE = 0.7;
/** Width of the box in font sizes: room for 9:59.99, so it never changes size during a run. */
export const TIMER_WIDTH = 3.5;

/** `size` is the font size in CSS pixels. */
export const SplitTimer = forwardRef<HTMLDivElement, { ms: number; size: number; className?: string; style?: CSSProperties }>(
  function SplitTimer({ ms, size, className = '', style }, ref) {
    const t = splitTime(ms);
    return (
      <div ref={ref} className={`split-timer ${className}`} style={{ fontSize: size, ...style }} role="timer" aria-label="Run time">
        <span>{t.main}</span><small>{t.decimals}</small>
      </div>
    );
  },
);

/** Updates a mounted timer without a React render, once per frame. */
export function setSplitTimer(el: HTMLElement, ms: number): void {
  const t = splitTime(ms);
  el.children[0].textContent = t.main;
  el.children[1].textContent = t.decimals;
}

/** The same timer on a canvas, for run videos. x, y is the box's bottom left corner. */
export function drawSplitTimer(ctx: CanvasRenderingContext2D, ms: number, x: number, y: number, size: number): void {
  const t = splitTime(ms);
  const w = size * TIMER_WIDTH, h = size * 1.15;
  ctx.save();
  ctx.fillStyle = '#000';
  ctx.fillRect(x, y - h, w, h);
  const green = ctx.createLinearGradient(0, y - h, 0, y);
  green.addColorStop(0, TIMER_GREEN[0]);
  green.addColorStop(1, TIMER_GREEN[1]);
  ctx.fillStyle = green;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  const right = x + w - size * 0.12, base = y - size * 0.22;
  ctx.font = `bold ${size * DECIMALS_SIZE}px ${TIMER_FONT}`;
  ctx.fillText(t.decimals, right, base);
  const decimals = ctx.measureText(t.decimals).width;
  ctx.font = `bold ${size}px ${TIMER_FONT}`;
  ctx.fillText(t.main, right - decimals, base);
  ctx.restore();
}
