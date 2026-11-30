import { useEffect, useRef } from 'react';
import { makeCanvas } from '../render/palette';
import { SPRITE_HALF, letterSprite, shadowSprite, type LetterState } from '../render/sprites';
import { useSettings } from '../store/settings';

const ADVANCE = 10;
const SPACE = 6;
const PAD = 4;
const HEIGHT = 22;

export function pastaWordWidth(text: string): number {
  let w = PAD * 2;
  for (const ch of text) w += ch === ' ' ? SPACE : ADVANCE;
  return w;
}

/** Draws text in the pasta alphabet. Used for the logo, the Golden Word reveal and share cards. */
export function drawPastaWord(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number, t: number, animate: boolean, state: LetterState, hc: boolean,
): void {
  let cx = x + PAD;
  let i = 0;
  for (const ch of text.toUpperCase()) {
    if (ch === ' ') {
      cx += SPACE;
      continue;
    }
    const bob = animate ? Math.round(Math.sin(t * 2.4 + i * 0.75) * 1.4) : 0;
    const bucket = animate ? Math.round(Math.sin(t * 1.1 + i * 1.7) * 1.2) : 0;
    const px = Math.round(cx + ADVANCE / 2 - SPRITE_HALF);
    const py = Math.round(y + HEIGHT / 2 - SPRITE_HALF + bob);
    ctx.globalAlpha = 0.7;
    ctx.drawImage(shadowSprite(ch, bucket), px + 1, py + 2);
    ctx.globalAlpha = 1;
    ctx.drawImage(letterSprite(ch, bucket, state, hc), px, py);
    cx += ADVANCE;
    i++;
  }
}

interface Props {
  text: string;
  scale: number; // CSS px per art px
  animate?: boolean;
  state?: LetterState;
  className?: string;
  label?: string;
}

export function PastaWord({ text, scale, animate = false, state = 'normal', className, label }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const settings = useSettings();
  const w = pastaWordWidth(text);
  const moving = animate && !settings.reducedMotion;

  useEffect(() => {
    const canvas = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    const dev = Math.max(1, Math.round(scale * dpr));
    canvas.width = w * dev;
    canvas.height = HEIGHT * dev;
    const ctx = canvas.getContext('2d')!;
    const art = makeCanvas(w, HEIGHT);
    const actx = art.getContext('2d')!;
    let raf = 0;
    const draw = (now: number) => {
      actx.clearRect(0, 0, w, HEIGHT);
      drawPastaWord(actx, text, 0, 0, now / 1000, moving, state, settings.highContrast);
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(art, 0, 0, canvas.width, canvas.height);
      if (moving) raf = requestAnimationFrame(draw);
    };
    draw(performance.now());
    return () => cancelAnimationFrame(raf);
  }, [text, scale, w, moving, state, settings.highContrast]);

  return (
    <canvas
      ref={ref}
      className={`pixel ${className ?? ''}`}
      style={{ width: w * scale, height: HEIGHT * scale }}
      role="img"
      aria-label={label ?? text}
    />
  );
}
