import { GLYPHS } from './glyphs';
import { PAL, makeCanvas, mix } from './palette';

// Pasta letter sprites. Each glyph is rotated by supersampled majority vote (so
// strokes stay solid at any angle), then shaded *after* rotation so the light
// always comes from the top-left of the screen, like a real overhead lamp.

export const SPRITE_SIZE = 17;
export const SPRITE_HALF = 8.5;
const ANGLE_STEP = 0.07; // rad per rotation frame (~4°)

export type LetterState = 'normal' | 'selected' | 'valid' | 'dup' | 'gold' | 'sub1' | 'sub2' | 'sub3';

export function angleBucket(a: number): number {
  return Math.round(a / ANGLE_STEP);
}

interface Mask {
  fill: Uint8Array;
  ring1: Uint8Array; // 1-pixel ring around the fill
  ring2: Uint8Array; // second ring (selection outline)
}

const maskCache = new Map<string, Mask>();
const spriteCache = new Map<string, HTMLCanvasElement>();

function buildMask(ch: string, bucket: number): Mask {
  const key = `${ch}:${bucket}`;
  const hit = maskCache.get(key);
  if (hit) return hit;
  const g = GLYPHS[ch] ?? GLYPHS.O;
  const S = SPRITE_SIZE;
  const theta = bucket * ANGLE_STEP;
  const cos = Math.cos(theta), sin = Math.sin(theta);
  // Keep even-width glyphs pixel-aligned at zero rotation.
  const ocx = g.w % 2 === 0 ? 8 : 8.5;
  const ocy = g.h % 2 === 0 ? 8 : 8.5;
  const gcx = g.w / 2, gcy = g.h / 2;
  const fill = new Uint8Array(S * S);
  const SS = 4;
  for (let j = 0; j < S; j++) {
    for (let i = 0; i < S; i++) {
      let count = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const dx = i + (sx + 0.5) / SS - ocx;
          const dy = j + (sy + 0.5) / SS - ocy;
          const gx = cos * dx + sin * dy + gcx;
          const gy = -sin * dx + cos * dy + gcy;
          if (gx >= 0 && gy >= 0 && gx < g.w && gy < g.h && g.px[Math.floor(gy) * g.w + Math.floor(gx)]) count++;
        }
      }
      if (count * 2 >= SS * SS) fill[j * S + i] = 1;
    }
  }
  const dilate = (src: Uint8Array, exclude: Uint8Array[]) => {
    const out = new Uint8Array(S * S);
    for (let j = 0; j < S; j++)
      for (let i = 0; i < S; i++) {
        const k = j * S + i;
        if (exclude.some((m) => m[k])) continue;
        let near = false;
        for (let y = -1; y <= 1 && !near; y++)
          for (let x = -1; x <= 1; x++) {
            const ii = i + x, jj = j + y;
            if (ii >= 0 && jj >= 0 && ii < S && jj < S && src[jj * S + ii]) {
              near = true;
              break;
            }
          }
        if (near) out[k] = 1;
      }
    return out;
  };
  const ring1 = dilate(fill, [fill]);
  const union = fill.map((v, k) => v | ring1[k]);
  const ring2 = dilate(union, [fill, ring1]);
  const m = { fill, ring1, ring2 };
  maskCache.set(key, m);
  return m;
}

interface Colors {
  hi: string; base: string; mid: string; shade: string; ring1: string; ring2: string | null;
}

/** Golden letters: deep metal gold with a bright halo, so they stand out from the pale pasta by shape and colour. */
const GOLD: Colors = { hi: '#FFFBD0', base: '#FFC928', mid: '#F09A10', shade: '#B85F08', ring1: '#3A1800', ring2: PAL.gold };

function colorsFor(state: LetterState, hc: boolean, gold: boolean): Colors {
  const base: Colors = gold ? GOLD : hc
    ? { hi: '#FFFFFF', base: '#FFF4D8', mid: '#F0DCA8', shade: '#D8B878', ring1: '#000000', ring2: null }
    : { hi: PAL.pastaHi, base: PAL.pasta, mid: PAL.pastaMid, shade: PAL.pastaShade, ring1: PAL.pastaOutline, ring2: null };
  // Selection keeps the dark outline next to the pasta (so the letter stays
  // legible) and adds a thin coloured halo outside it.
  switch (state) {
    case 'selected':
      return { ...base, ring2: PAL.text };
    case 'valid':
      return { ...base, ring2: PAL.good };
    case 'dup':
      return { ...base, ring2: PAL.dim };
    case 'gold':
      return { ...base, ring2: PAL.gold };
    case 'sub1':
    case 'sub2':
    case 'sub3': {
      const t = state === 'sub1' ? 0.25 : state === 'sub2' ? 0.5 : 0.78;
      return {
        hi: mix(PAL.brothLight, base.hi, t),
        base: mix(PAL.brothLight, base.base, t),
        mid: mix(PAL.brothMid, base.mid, t),
        shade: mix(PAL.brothMid, base.shade, t),
        ring1: mix(PAL.brothDark, base.ring1, t),
        ring2: null,
      };
    }
    default:
      return base;
  }
}

export function letterSprite(ch: string, bucket: number, state: LetterState, hc: boolean, gold = false): HTMLCanvasElement {
  const key = `${ch}:${bucket}:${state}:${hc ? 1 : 0}${gold ? ':gold' : ''}`;
  const hit = spriteCache.get(key);
  if (hit) return hit;
  const S = SPRITE_SIZE;
  const m = buildMask(ch, bucket);
  const col = colorsFor(state, hc, gold);
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const at = (i: number, j: number) => i >= 0 && j >= 0 && i < S && j < S && m.fill[j * S + i] === 1;
  for (let j = 0; j < S; j++) {
    for (let i = 0; i < S; i++) {
      const k = j * S + i;
      let color: string | null = null;
      if (m.fill[k]) {
        const top = !at(i, j - 1), bottom = !at(i, j + 1);
        const left = !at(i - 1, j), right = !at(i + 1, j);
        if (top && !bottom) color = col.hi;
        else if (bottom && !top) color = col.shade;
        else if (right && !left) color = col.mid;
        else color = col.base;
      } else if (m.ring1[k]) color = col.ring1;
      else if (m.ring2[k] && col.ring2) color = col.ring2;
      if (color) {
        ctx.fillStyle = color;
        ctx.fillRect(i, j, 1, 1);
      }
    }
  }
  spriteCache.set(key, c);
  return c;
}

/** Soft drop shadow cast onto the broth (down-right, away from the light). */
export function shadowSprite(ch: string, bucket: number): HTMLCanvasElement {
  const key = `${ch}:${bucket}:shadow`;
  const hit = spriteCache.get(key);
  if (hit) return hit;
  const S = SPRITE_SIZE;
  const m = buildMask(ch, bucket);
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = PAL.letterShadow;
  for (let k = 0; k < S * S; k++) if (m.fill[k] || m.ring1[k]) ctx.fillRect(k % S, Math.floor(k / S), 1, 1);
  spriteCache.set(key, c);
  return c;
}
