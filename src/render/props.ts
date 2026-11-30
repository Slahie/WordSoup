import { BAYER4, makeCanvas } from './palette';

// Procedural pixel-art kitchen props. Each prop is evaluated pixel by pixel from
// a shape function, lit from the top-left like the bowl, quantised to a small
// palette with ordered dithering, then given a dark outline and a drop shadow.

export interface Prop {
  canvas: HTMLCanvasElement;
  shadow: HTMLCanvasElement;
  w: number;
  h: number;
  /** Tight box around the visible pixels (rotated props have lots of empty canvas). */
  bounds: { x: number; y: number; w: number; h: number };
}

type Tones = readonly string[]; // dark -> light

const LIGHT = (() => {
  const v = [-0.5, -0.62, 0.6];
  const n = Math.hypot(v[0], v[1], v[2]);
  return v.map((x) => x / n);
})();

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
function hash2(x: number, y: number, seed = 0): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Light a surface normal (screen space) and pick a dithered tone. */
function lit(tones: Tones, nx: number, ny: number, nz: number, i: number, j: number, bias = 0): string {
  const d = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2];
  const t = clamp((d + 0.2) / 1.15 + bias, 0, 1) * (tones.length - 1) + (BAYER4[j & 3][i & 3] - 0.5) * 0.9;
  return tones[clamp(Math.round(t), 0, tones.length - 1)];
}

/** Rotate a local-space normal into screen space. */
function rot(nx: number, ny: number, angle: number): [number, number] {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [c * nx - s * ny, s * nx + c * ny];
}

/**
 * Builds a prop from fill(x, y) -> colour | null over a w×h grid, then adds a
 * 1-px outline around the silhouette and a matching shadow mask.
 */
export function makeProp(w: number, h: number, fill: (x: number, y: number) => string | null, outline = '#120A06'): Prop {
  const cells: (string | null)[] = new Array(w * h).fill(null);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cells[y * w + x] = fill(x, y);
  const canvas = makeCanvas(w + 2, h + 2);
  const shadow = makeCanvas(w + 2, h + 2);
  const ctx = canvas.getContext('2d')!;
  const sctx = shadow.getContext('2d')!;
  sctx.fillStyle = 'rgba(0,0,0,0.5)';
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && cells[y * w + x] !== null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let y = -1; y <= h; y++)
    for (let x = -1; x <= w; x++) {
      const c = at(x, y) ? cells[y * w + x] : at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1) ? outline : null;
      if (!c) continue;
      ctx.fillStyle = c;
      ctx.fillRect(x + 1, y + 1, 1, 1);
      sctx.fillRect(x + 1, y + 1, 1, 1);
      minX = Math.min(minX, x + 1); maxX = Math.max(maxX, x + 1);
      minY = Math.min(minY, y + 1); maxY = Math.max(maxY, y + 1);
    }
  const bounds = minX === Infinity ? { x: 0, y: 0, w: 0, h: 0 } : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  return { canvas, shadow, w: w + 2, h: h + 2, bounds };
}

export function drawProp(ctx: CanvasRenderingContext2D, p: Prop, x: number, y: number, shadow = true): void {
  if (shadow) ctx.drawImage(p.shadow, Math.round(x) + 2, Math.round(y) + 3);
  ctx.drawImage(p.canvas, Math.round(x), Math.round(y));
}

// ---------------------------------------------------------------- palettes

const TOMATO: Tones = ['#3A0D07', '#5A160D', '#7E2213', '#A0311C', '#BC4426', '#D2603A'];
const SEPAL: Tones = ['#13220A', '#1F3812', '#30521C', '#446E28', '#5E8A36'];
const GARLIC: Tones = ['#3A3022', '#62574A', '#8E8470', '#B4AA90', '#D2C8AE', '#E8E0CA'];
const LEAF: Tones = ['#0D1A09', '#183010', '#244618', '#335E22', '#477A2E', '#64963E'];
const WOOD: Tones = ['#22150B', '#3A2616', '#523622', '#66462E', '#7A5638', '#8E6844'];
const CRUST: Tones = ['#3A200E', '#562F14', '#74421C', '#925826', '#AA6E32'];
const CRUMB: Tones = ['#A88050', '#C09862', '#D6B07A', '#E6C690', '#F0D6A6'];
const STEEL: Tones = ['#14181A', '#2C3236', '#465056', '#66727A', '#8C989E', '#B6C0C4', '#DEE4E6'];

// ---------------------------------------------------------------- props

/** A ripe tomato seen from above: lobed body, green star calyx, glossy highlight. */
export function tomato(r: number, phase: number): Prop {
  const S = Math.ceil(r * 2.15) + 2, c = S / 2;
  return makeProp(S, S, (x, y) => {
    const dx = x + 0.5 - c, dy = y + 0.5 - c;
    const d = Math.hypot(dx, dy), th = Math.atan2(dy, dx);
    const rr = r * (1 + 0.045 * Math.cos(5 * th + phase));
    if (d > rr) return null;
    // Calyx: five tapering sepals and a stem nub.
    if (d < 1.8) return d < 1 ? '#2A3A14' : '#6E8C3A';
    const reach = r * 0.62;
    if (d < reach) {
      for (let k = 0; k < 5; k++) {
        let da = th - (phase + (k * Math.PI * 2) / 5 + 0.3);
        da = Math.atan2(Math.sin(da), Math.cos(da));
        const half = Math.max(0.55, 2.4 * (1 - d / reach));
        if (Math.abs(da) * d < half) {
          const side = da > 0 ? -0.35 : 0.35;
          return lit(SEPAL, dx / r + side, dy / r, 0.7, x, y);
        }
      }
    }
    // Glossy highlight.
    const hx = dx + rr * 0.4, hy = dy + rr * 0.42;
    if (hx * hx + hy * hy < (rr * 0.13) ** 2) return '#F0A882';
    if ((hx - rr * 0.22) ** 2 + (hy + rr * 0.04) ** 2 < (rr * 0.06) ** 2 + 0.4) return '#E28A64';
    const nx = dx / rr, ny = dy / rr;
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    // Shallow dimple around the calyx.
    const dimple = 1 - smooth(0, r * 0.35, d);
    return lit(TOMATO, nx * (1 - dimple) - nx * dimple * 0.6, ny * (1 - dimple) - ny * dimple * 0.6, nz, x, y);
  }, '#1A0604');
}

/** A tomato cut in half, cut face up: skin, flesh, jelly-filled seed chambers. */
export function tomatoHalf(r: number, phase: number): Prop {
  const S = Math.ceil(r * 2) + 2, c = S / 2;
  return makeProp(S, S, (x, y) => {
    const dx = x + 0.5 - c, dy = y + 0.5 - c;
    const d = Math.hypot(dx, dy), th = Math.atan2(dy, dx);
    if (d > r) return null;
    if (d > r - 1.4) return dx + dy < 0 ? '#A0311C' : '#5A160D';
    if (d < r * 0.24) return hash2(x, y, 3) < 0.15 ? '#F0C8A0' : '#D86A48';
    for (let k = 0; k < 3; k++) {
      let da = th - (phase + (k * Math.PI * 2) / 3);
      da = Math.atan2(Math.sin(da), Math.cos(da));
      if (Math.abs(da) < 0.78 && d > r * 0.34 && d < r * 0.8) {
        const seed = hash2(x, y, 7) < 0.12;
        if (seed) return '#EAD07A';
        return Math.abs(da) > 0.62 || d > r * 0.74 ? '#D2583A' : dx + dy < -2 ? '#F09068' : '#E2744E';
      }
    }
    const shine = (dx + r * 0.35) ** 2 + (dy + r * 0.35) ** 2 < 2.5;
    return shine ? '#F4B898' : dx + dy < 0 ? '#C8442A' : '#B23A24';
  }, '#1A0604');
}

/** Garlic bulb from above: segmented cloves around a dry papery tip. */
export function garlic(r: number): Prop {
  const S = Math.ceil(r * 2.1) + 2, c = S / 2;
  return makeProp(S, S, (x, y) => {
    const dx = x + 0.5 - c, dy = y + 0.5 - c;
    const d = Math.hypot(dx, dy), th = Math.atan2(dy, dx);
    const rr = r * (1 + 0.06 * Math.cos(7 * th));
    if (d > rr) return null;
    if (d < 2.2) return d < 1.2 ? '#4A3C2A' : '#8A7A5A';
    const lobe = Math.cos(7 * th);
    if (lobe < -0.86 && d > r * 0.3) return GARLIC[1];
    const nx = dx / rr, ny = dy / rr;
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    const [tx, ty] = [-Math.sin(th), Math.cos(th)];
    const tilt = Math.sin(7 * th) * 0.45 * smooth(0.2, 0.7, d / rr);
    if (hash2(x, y, 11) < 0.05 && d > 3) return GARLIC[5];
    return lit(GARLIC, nx + tx * tilt, ny + ty * tilt, nz, x, y, 0.05);
  }, '#1A140C');
}

/** A single loose garlic clove. */
export function garlicClove(len: number, angle: number): Prop {
  const S = Math.ceil(len * 1.2) + 2, c = S / 2;
  return makeProp(S, S, (x, y) => {
    const px = x + 0.5 - c, py = y + 0.5 - c;
    const [u, v] = rot(px, py, -angle);
    const t = u / (len / 2);
    if (Math.abs(t) > 1) return null;
    const curve = (1 - t * t) * len * 0.12;
    const half = len * 0.24 * Math.sqrt(1 - t * t) * (t > 0.6 ? (1 - t) * 2.5 : 1);
    if (v < curve - half || v > curve + half * 0.8) return null;
    if (t > 0.86) return '#6A5A40';
    const [nx, ny] = rot(0, (v - curve) / (half || 1), angle);
    return lit(GARLIC, nx, ny, 0.6, x, y, 0.05);
  }, '#1A140C');
}

/** A basil leaf: pointed oval with a lit central vein. */
export function leaf(len: number, width: number, angle: number): Prop {
  const S = Math.ceil(len + 4) * 2, c = S / 2;
  return makeProp(S, S, (x, y) => {
    const px = x + 0.5 - c, py = y + 0.5 - c;
    const [u, v] = rot(px, py, -angle);
    if (u < 0 || u > len) return null;
    // Basil: widest just behind the middle, tapering to a pointed tip.
    const t = u / len;
    const half = width * Math.sin(Math.PI * Math.pow(t, 0.8)) * (t > 0.6 ? 1 - (t - 0.6) * 0.9 : 1);
    if (Math.abs(v) > half) return null;
    if (Math.abs(v) < 0.6 && u > 0.5 && u < len - 2) return LEAF[5];
    const side = ((u * 0.8 + Math.abs(v) * 1.1) % 4.2) < 0.7 && Math.abs(v) > 1.2 && Math.abs(v) < half - 0.8;
    const [nx, ny] = rot(0, (v / (half || 1)) * 0.8, angle);
    return lit(LEAF, nx, ny, 0.65, x, y, side ? -0.12 : 0);
  }, '#081006');
}

/** A slice of crusty bread lying flat: dark crust ring, airy crumb. */
export function breadSlice(w: number, h: number, angle: number): Prop {
  const S = Math.ceil(Math.max(w, h) * 1.2) + 2, c = S / 2;
  const a = w / 2, b = h / 2;
  const shape = (u: number, v: number, k: number) => {
    // Rounded-square loaf profile, slightly domed at the top.
    const aa = a - k, bb = b - k;
    if (aa <= 0 || bb <= 0) return false;
    const dome = v < 0 ? 1 + 0.18 * (-v / bb) : 1;
    return Math.pow(Math.abs(u) / (aa * dome), 2.6) + Math.pow(Math.abs(v) / bb, 2.6) <= 1;
  };
  return makeProp(S, S, (x, y) => {
    const px = x + 0.5 - c, py = y + 0.5 - c;
    const [u, v] = rot(px, py, -angle);
    if (!shape(u, v, 0)) return null;
    if (!shape(u, v, 2.6)) {
      const [nx, ny] = rot(u / a, v / b, angle);
      return lit(CRUST, nx, ny, 0.5, x, y);
    }
    // Crumb with air pockets.
    const cell = hash2(Math.floor((u + 40) / 3), Math.floor((v + 40) / 3), 5);
    if (cell < 0.16 && hash2(x, y, 9) < 0.7) return CRUMB[0];
    if (cell > 0.93) return CRUMB[4];
    const [nx, ny] = rot(u / a, v / b, angle);
    return lit(CRUMB, nx * 0.4, ny * 0.4, 0.9, x, y, 0.08);
  }, '#140A04');
}

/** A wooden cutting board with a juice groove and a handle with a hanging hole. */
export function cuttingBoard(w: number, h: number): Prop {
  const handleW = 16, bodyW = w - handleW;
  const sdBox = (px: number, py: number, hw: number, hh: number, r: number) => {
    const qx = Math.abs(px) - hw + r, qy = Math.abs(py) - hh + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  return makeProp(w, h, (x, y) => {
    const px = x + 0.5 - bodyW / 2, py = y + 0.5 - h / 2;
    const body = sdBox(px, py, bodyW / 2, h / 2, 7);
    const hx = x + 0.5 - (bodyW + handleW / 2 - 3), hy = py;
    const handle = sdBox(hx, hy, handleW / 2 + 3, 11, 9);
    const hole = Math.hypot(x + 0.5 - (bodyW + handleW / 2 - 1), py) - 3.4;
    const dist = Math.min(body, handle);
    if (dist > 0 || hole < 0) return null;
    // Bevelled edge, lit from the top-left.
    if (dist > -2.2 || hole < 1.6) {
      const e = hole < 1.6 ? -1 : 1;
      return (px + py) * e < 0 ? WOOD[5] : WOOD[1];
    }
    // Juice groove.
    const groove = sdBox(px, py, bodyW / 2 - 6, h / 2 - 6, 5);
    if (Math.abs(groove) < 0.7 && x < bodyW - 4) return WOOD[1];
    if (groove > 0.7 && groove < 1.6 && px + py > 0 && x < bodyW - 4) return WOOD[4];
    // Grain.
    const g = Math.sin(y * 0.62 + Math.sin(x * 0.045 + y * 0.03) * 2.4 + Math.sin(x * 0.13) * 0.4);
    const knot = Math.hypot(x - bodyW * 0.68, y - h * 0.32);
    const ring = knot < 6 ? Math.sin(knot * 1.4) : 0;
    const t = 2.6 + g * 0.8 + ring * 0.7 + (hash2(x, y, 2) - 0.5) * 0.6;
    return WOOD[clamp(Math.round(t), 1, 4)];
  }, '#0E0804');
}

/** A chef's knife: straight spine, curved edge with a bright bevel, riveted handle. */
export function knife(len: number, angle: number): Prop {
  const blade = len * 0.66, bolster = 3, handle = len - blade - bolster;
  const S = Math.ceil(len * 1.05) + 4, c = S / 2;
  return makeProp(S, S, (x, y) => {
    const px = x + 0.5 - c, py = y + 0.5 - c;
    const [lu, v] = rot(px, py, -angle);
    const u = lu + len / 2; // 0 = tip
    if (u < 0 || u > len) return null;
    if (u < blade) {
      const depth = 8.5 * Math.pow(smooth(0, blade * 0.38, u), 0.7);
      if (v < -3.5 || v > -3.5 + depth) return null;
      const e = v - (-3.5 + depth);
      if (e > -1.1) return STEEL[6];
      if (e > -2.2) return STEEL[5];
      if (v < -2.6) return STEEL[2];
      return (Math.floor(u / 5) + Math.floor(v)) % 7 === 0 ? STEEL[5] : STEEL[4];
    }
    if (u < blade + bolster) return Math.abs(v) <= 4.5 ? (v < 0 ? STEEL[5] : STEEL[3]) : null;
    const hu = u - blade - bolster;
    const half = 3.6 + (hu > handle - 4 ? -(hu - (handle - 4)) * 0.5 : 0);
    if (Math.abs(v) > half) return null;
    const rivet = [handle * 0.2, handle * 0.5, handle * 0.8].some((ru) => Math.abs(hu - ru) < 1.1) && Math.abs(v) < 1.1;
    if (rivet) return '#C2CCD0';
    return v < -1.8 ? '#4A3A30' : v < 1.4 ? '#2A1E18' : '#18100C';
  }, '#08090A');
}

/** Soup spoon: a big oval head with a smooth flared neck and a widening handle. */
export function spoon(len: number, angle: number): Prop {
  const headRx = 10.5, headRy = 14.5, headC = headRy;
  const neckStart = headRy * 2 - 3;
  const handleLen = len - neckStart;
  const S = Math.ceil(len * 1.1) + 6, c = S / 2;
  return makeProp(S, S, (x, y) => {
    const px = x + 0.5 - c, py = y + 0.5 - c;
    const [lv, lu] = rot(px, py, -angle);
    const u = lu + len / 2, v = lv;
    // Head (concave bowl with a convex rim).
    const hx = v / headRx, hy = (u - headC) / headRy;
    const hd = hx * hx + hy * hy;
    if (hd <= 1) {
      const inner = (v / (headRx - 2.2)) ** 2 + ((u - headC) / (headRy - 2.4)) ** 2;
      const [nx, ny] = rot(hx, hy, angle);
      if (inner < 1) {
        // Concave: lit on the far side, with a reflected highlight.
        const spot = ((v - 3.5) / 3) ** 2 + ((u - headC - 5) / 4.5) ** 2 < 1;
        if (spot) return STEEL[6];
        return lit(STEEL, -nx * 0.8, -ny * 0.8, 0.55, x, y, -0.05);
      }
      return lit(STEEL, nx, ny, 0.35, x, y, 0.08);
    }
    // Neck and handle.
    if (u < neckStart || u > len) return null;
    const t = (u - neckStart) / handleLen;
    const flare = 4.2 * (1 - smooth(0, 0.24, t));
    const body = 1.9 + 1.8 * smooth(0.3, 0.92, t);
    let half = Math.max(flare, body);
    if (t > 0.93) half *= Math.sqrt(Math.max(0, 1 - ((t - 0.93) / 0.07) ** 2));
    if (Math.abs(v) > half) return null;
    const [nx, ny] = rot(v / (half || 1), 0, angle);
    return lit(STEEL, nx, ny, 0.7, x, y, 0.05);
  }, '#08090A');
}
