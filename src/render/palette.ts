// Word Soup palette. Base colours come from the art direction; the rest are
// shades derived from them so the whole game stays in one limited palette.
export const PAL = {
  bg: '#181510',
  bg2: '#30251C',
  broth: '#963C23',
  brothHi: '#D56B2D',
  pasta: '#F5D58B',
  text: '#FFF0D0',
  good: '#A8C66C',
  gold: '#FFCF45',

  brothDeep: '#4A1A0E',
  brothDark: '#5E2414',
  brothMid: '#7A2E1A',
  brothLight: '#A8462A',
  brothSpark: '#F09A4A',

  pastaHi: '#FFF0D0',
  pastaMid: '#E3BC6E',
  pastaShade: '#B98A48',
  pastaOutline: '#3A160A',
  letterShadow: '#2A0C05',

  rim: ['#F2E6C9', '#DCCBA6', '#BBA67F', '#8E7B5C', '#5E503D'],
  rimOutline: '#1E1812',
  rimBand: ['#A0553A', '#7A3E2A'],

  herb: ['#3E5A22', '#5C7A2E', '#7E9A3E'],
  bad: '#C8553A',
  dim: '#8E7B5C',
} as const;

export const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
].map((row) => row.map((v) => (v + 0.5) / 16));

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mix(a: string, b: string, t: number): string {
  const A = hexToRgb(a), B = hexToRgb(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
