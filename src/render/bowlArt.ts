import { BOWL_CX, BOWL_CY, BROTH_RADIUS, BUFFER_SIZE, RIM_OUTER_RADIUS } from '../game/rules';
import { BAYER4, PAL, makeCanvas } from './palette';

// Static, precomputed pixel art for the bowl: drop shadow, dithered ceramic rim,
// broth base with a darkened inner edge, and pixel rings for the heat glow.

export interface HeatPixel { x: number; y: number; a: number } // a = angle around the bowl

export interface BowlArt {
  shadow: HTMLCanvasElement;
  broth: HTMLCanvasElement;
  brothHC: HTMLCanvasElement;
  rim: HTMLCanvasElement;
  glow: HeatPixel[][];
  edge: HeatPixel[][];
}

let cached: BowlArt | null = null;
export function bowlArt(): BowlArt {
  if (!cached) cached = build();
  return cached;
}

const L = (() => {
  const v = [-0.55, -0.65, 0.75];
  const n = Math.hypot(v[0], v[1], v[2]);
  return v.map((x) => x / n);
})();

function build(): BowlArt {
  const S = BUFFER_SIZE;

  // --- Bowl shadow on the counter ---
  const shadow = makeCanvas(S, S);
  {
    const ctx = shadow.getContext('2d')!;
    for (let j = 0; j < S; j++)
      for (let i = 0; i < S; i++) {
        const d = Math.hypot(i + 0.5 - BOWL_CX - 3, j + 0.5 - BOWL_CY - 4);
        const edge = RIM_OUTER_RADIUS + 1 - d;
        if (edge < 0) continue;
        const dense = edge > 2 || BAYER4[j & 3][i & 3] < edge / 2;
        if (!dense) continue;
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.fillRect(i, j, 1, 1);
      }
  }

  // --- Ceramic rim ---
  const rim = makeCanvas(S, S);
  {
    const ctx = rim.getContext('2d')!;
    const width = RIM_OUTER_RADIUS - BROTH_RADIUS;
    for (let j = 0; j < S; j++)
      for (let i = 0; i < S; i++) {
        const dx = i + 0.5 - BOWL_CX, dy = j + 0.5 - BOWL_CY;
        const d = Math.hypot(dx, dy);
        if (d > RIM_OUTER_RADIUS || d <= BROTH_RADIUS) continue;
        const u = (d - BROTH_RADIUS) / width;
        let color: string;
        if (d > RIM_OUTER_RADIUS - 1) color = PAL.rimOutline;
        else if (d < BROTH_RADIUS + 1) color = PAL.brothDeep;
        else {
          // Height profile: inner wall rises, rounded lip, outer slope falls away.
          const slope = u < 0.32 ? 2.4 : u < 0.62 ? (0.47 - u) * 5 : -1.7;
          const rx = dx / d, ry = dy / d;
          let nx = -slope * rx, ny = -slope * ry, nz = 1;
          const nn = Math.hypot(nx, ny, nz);
          nx /= nn; ny /= nn; nz /= nn;
          let shade = nx * L[0] + ny * L[1] + nz * L[2];
          if (u < 0.12) shade -= 0.35; // occlusion where the wall meets the soup
          if (u > 0.9) shade -= 0.2;
          const level = Math.max(0, Math.min(4, Math.floor((shade + 0.25) * 3.6 + BAYER4[j & 3][i & 3] - 0.5)));
          const band = Math.abs(u - 0.5) < 0.06;
          color = band ? PAL.rimBand[level >= 3 ? 0 : 1] : PAL.rim[4 - level];
        }
        ctx.fillStyle = color;
        ctx.fillRect(i, j, 1, 1);
      }
  }

  // --- Broth base ---
  const makeBroth = (hc: boolean) => {
    const c = makeCanvas(S, S);
    const ctx = c.getContext('2d')!;
    const tones = hc
      ? ['#2A0E06', '#381208', '#46160A', '#50190C', '#5A1E10']
      : [PAL.brothDeep, PAL.brothDark, PAL.brothMid, PAL.broth, PAL.brothLight];
    for (let j = 0; j < S; j++)
      for (let i = 0; i < S; i++) {
        const dx = i + 0.5 - BOWL_CX, dy = j + 0.5 - BOWL_CY;
        const d = Math.hypot(dx, dy);
        if (d > BROTH_RADIUS + 0.5) continue;
        const b = BAYER4[j & 3][i & 3];
        let level = 3;
        // Large, soft tonal variation across the surface.
        const wave = Math.sin(dx * 0.09 + dy * 0.05) * Math.sin(dy * 0.08 - dx * 0.03);
        if (wave > 0.55 && b < (wave - 0.55) * 2) level = 4;
        // Darkened inner edge.
        const e = BROTH_RADIUS - d;
        if (e < 7 && b > e / 7) level = Math.min(level, 2);
        if (e < 3 && b > e / 3) level = 1;
        // Rim shadow on the side facing the light.
        const near = Math.hypot(dx - 4.5, dy - 5.5);
        const far = Math.hypot(dx - 9, dy - 11);
        if (near > BROTH_RADIUS) level = Math.min(level, 0 + (b < 0.25 ? 1 : 0));
        else if (far > BROTH_RADIUS && b > 0.35) level = Math.min(level, 1);
        ctx.fillStyle = tones[level];
        ctx.fillRect(i, j, 1, 1);
      }
    return c;
  };

  // --- Pixel rings used by the heat effects ---
  // glow[k]: pixels k+1 px outside the rim. edge[k]: pixels k px inside the broth's edge.
  const glow: HeatPixel[][] = [[], [], [], []];
  const edge: HeatPixel[][] = [[], [], []];
  for (let j = 0; j < S; j++)
    for (let i = 0; i < S; i++) {
      const dx = i + 0.5 - BOWL_CX, dy = j + 0.5 - BOWL_CY;
      const d = Math.hypot(dx, dy);
      const a = Math.atan2(dy, dx);
      const o = Math.floor(d - RIM_OUTER_RADIUS);
      if (o >= 0 && o < glow.length) glow[o].push({ x: i, y: j, a });
      const e = Math.floor(BROTH_RADIUS - d);
      if (e >= 0 && e < edge.length) edge[e].push({ x: i, y: j, a });
    }

  return {
    shadow,
    broth: makeBroth(false),
    brothHC: makeBroth(true),
    rim,
    glow,
    edge,
  };
}
