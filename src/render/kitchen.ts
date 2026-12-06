import { Rng } from '../game/rng';
import { BAYER4, makeCanvas } from './palette';
import { breadSlice, cuttingBoard, drawProp, garlic, garlicClove, knife, leaf, spoon, tomato, tomatoHalf, type Prop } from './props';

// The kitchen around the bowl: a dark wooden countertop, a tiled backsplash,
// a woven mat under the bowl and life-size props kept to the edges of the screen.

export interface Rect { x: number; y: number; w: number; h: number }
export interface KitchenLayout {
  width: number; // CSS px
  height: number;
  dpr: number;
  scale: number; // device px per art px (matches the bowl)
  bowl: { cx: number; cy: number; r: number } | null; // CSS px, r = outer rim radius
  keepOut: Rect[]; // CSS px areas props must avoid (HUD, buttons)
}

function disc(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, fill: (dx: number, dy: number, d: number) => string | null): void {
  for (let y = -r; y <= r; y++)
    for (let x = -r; x <= r; x++) {
      const d = Math.hypot(x, y);
      if (d > r + 0.3) continue;
      const c = fill(x, y, d);
      if (!c) continue;
      ctx.fillStyle = c;
      ctx.fillRect(cx + x, cy + y, 1, 1);
    }
}

// Every piece below is drawn pixel by pixel, and the title screen re-lays out several times while
// fonts and the word list arrive. Each piece is drawn once and stamped from then on.
const props = new Map<Function, Map<string, Prop>>();
/** A prop from the cache; the same maker and arguments always draw the same pixels. */
function cached<A extends number[]>(make: (...args: A) => Prop, ...args: A): Prop {
  let byArgs = props.get(make);
  if (!byArgs) props.set(make, byArgs = new Map());
  const key = args.join(',');
  let p = byArgs.get(key);
  if (!p) byArgs.set(key, p = make(...args));
  return p;
}

const stamps = new Map<string, HTMLCanvasElement>();
/** Draws `paint` once into a cached canvas whose origin sits `pad` px in, then stamps it at (x, y). */
function stamp(ctx: CanvasRenderingContext2D, key: string, x: number, y: number, pad: number, size: number,
  paint: (c: CanvasRenderingContext2D) => void): void {
  let c = stamps.get(key);
  if (!c) {
    c = makeCanvas(size, size);
    const sctx = c.getContext('2d')!;
    sctx.translate(pad, pad);
    paint(sctx);
    stamps.set(key, c);
  }
  ctx.drawImage(c, x - pad, y - pad);
}

function shaker(ctx: CanvasRenderingContext2D, cx: number, cy: number, dark: boolean): void {
  stamp(ctx, `shaker:${dark}`, cx, cy, 7, 7 * 2 + 4, (c) => shakerArt(c, 0, 0, dark));
}

function shakerArt(ctx: CanvasRenderingContext2D, cx: number, cy: number, dark: boolean): void {
  disc(ctx, cx + 1, cy + 2, 7, () => 'rgba(0,0,0,0.45)');
  disc(ctx, cx, cy, 7, (dx, dy, d) => {
    if (d > 6.4) return '#141412';
    if (d > 5.2) return dx + dy < 0 ? '#8E8E84' : '#56564E';
    const cap = dark ? ['#4A4A44', '#3A3A34'] : ['#BABAB0', '#9A9A90'];
    if ((Math.abs(dx) === 2 || dx === 0) && (Math.abs(dy) === 2 || dy === 0) && !(dx === 0 && dy === 0)) return dark ? '#121210' : '#3A3A34';
    return dx + dy < -2 ? cap[0] : cap[1];
  });
}

function mat(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  stamp(ctx, `mat:${r}`, cx, cy, r, r * 2 + 5, (c) => matArt(c, 0, 0, r));
}

function matArt(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  disc(ctx, cx + 2, cy + 3, r, () => 'rgba(0,0,0,0.4)');
  disc(ctx, cx, cy, r, (dx, dy, d) => {
    if (d > r - 0.8) return '#120C07';
    const ring = Math.floor(d / 3);
    const ang = Math.atan2(dy, dx);
    const stitch = Math.floor((ang + Math.PI) * (d / 3)) % 2;
    const lit = dx + dy < 0;
    return ring % 2 === stitch ? (lit ? '#5A4428' : '#4A3820') : lit ? '#4A3820' : '#3C2C18';
  });
}

/** A stem through a list of points (smoothed as a quadratic chain), with a dark outline. */
function vine(ctx: CanvasRenderingContext2D, pts: [number, number][], thick = 1): void {
  const path: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
    for (let k = 0; k < n; k++) path.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
  }
  path.push(pts[pts.length - 1]);
  // Light smoothing so corners read as a curved stem.
  const sm = path.map((p, i) => {
    const a = path[Math.max(0, i - 3)], b = path[Math.min(path.length - 1, i + 3)];
    return [(a[0] + p[0] * 2 + b[0]) / 4, (a[1] + p[1] * 2 + b[1]) / 4] as [number, number];
  });
  const stroke = (color: string, grow: number) => {
    ctx.fillStyle = color;
    for (const [x, y] of sm) ctx.fillRect(Math.round(x) - grow, Math.round(y) - grow, thick + grow * 2, thick + grow * 2);
  };
  stroke('#0C1606', 1);
  stroke('#456A26', 0);
  ctx.fillStyle = '#6A9238';
  sm.forEach(([x, y], i) => i % 5 === 0 && ctx.fillRect(Math.round(x), Math.round(y), 1, 1));
}

/** Where things ended up, in CSS px, for callers that draw beside them. */
export interface KitchenPlacement {
  /** The soup spoon, or null when there was no room for it. */
  spoon: Rect | null;
}

export function renderKitchen(canvas: HTMLCanvasElement, L: KitchenLayout): KitchenPlacement {
  const devW = Math.round(L.width * L.dpr), devH = Math.round(L.height * L.dpr);
  canvas.width = devW;
  canvas.height = devH;
  const k = L.scale / L.dpr; // CSS px per art px
  const W = Math.ceil(devW / L.scale), H = Math.ceil(devH / L.scale);
  const art = makeCanvas(W, H);
  const ctx = art.getContext('2d')!;
  const rng = new Rng(20261129);
  const toArt = (v: number) => Math.round(v / k);

  // Countertop planks.
  const portrait = H > W;
  const splash = Math.round(H * (portrait ? 0.07 : 0.12));
  let y = splash + 4;
  let row = 0;
  while (y < H) {
    const ph = 13 + rng.int(4);
    ctx.fillStyle = row % 2 ? '#2A2017' : '#30251C';
    ctx.fillRect(0, y, W, ph);
    ctx.fillStyle = '#15100B';
    ctx.fillRect(0, y, W, 1);
    ctx.fillStyle = '#3A2D21';
    ctx.fillRect(0, y + 1, W, 1);
    let jx = -rng.int(80);
    while (jx < W) {
      jx += 60 + rng.int(70);
      ctx.fillStyle = '#15100B';
      ctx.fillRect(jx, y + 1, 1, ph - 1);
      ctx.fillStyle = '#3A2D21';
      ctx.fillRect(jx + 1, y + 2, 1, ph - 2);
    }
    const n = Math.floor((W * ph) / 90);
    for (let g = 0; g < n; g++) {
      ctx.fillStyle = g % 4 === 0 ? '#382B1F' : '#211912';
      ctx.fillRect(rng.int(W), y + 2 + rng.int(ph - 3), 3 + rng.int(12), 1);
    }
    y += ph;
    row++;
  }

  // Backsplash: dark subway tiles, then the counter's front edge.
  for (let ty = 0, r = 0; ty < splash; ty += 8, r++) {
    for (let tx = r % 2 ? -7 : 0; tx < W; tx += 14) {
      ctx.fillStyle = '#121310';
      ctx.fillRect(tx, ty, 14, 8);
      ctx.fillStyle = (tx + ty) % 3 === 0 ? '#262A24' : '#23261F';
      ctx.fillRect(tx + 1, ty + 1, 12, 6);
      ctx.fillStyle = '#30352D';
      ctx.fillRect(tx + 1, ty + 1, 12, 1);
      ctx.fillRect(tx + 1, ty + 1, 1, 6);
    }
  }
  ctx.fillStyle = '#0E0A07';
  ctx.fillRect(0, splash, W, 1);
  ctx.fillStyle = '#4A3828';
  ctx.fillRect(0, splash + 1, W, 1);
  ctx.fillStyle = '#3A2C1F';
  ctx.fillRect(0, splash + 2, W, 1);
  ctx.fillStyle = '#15100B';
  ctx.fillRect(0, splash + 3, W, 1);

  // Mat under the bowl.
  // Interface elements get a little breathing room so props never crowd text or buttons.
  const keep: Rect[] = L.keepOut.map((r) => ({ x: toArt(r.x) - 5, y: toArt(r.y) - 5, w: toArt(r.w) + 10, h: toArt(r.h) + 10 }));
  let bowl: { x: number; y: number; r: number } | null = null;
  if (L.bowl) {
    bowl = { x: toArt(L.bowl.cx), y: toArt(L.bowl.cy), r: toArt(L.bowl.r) };
    mat(ctx, bowl.x, bowl.y, bowl.r + 9);
  }

  // Props go only where they don't cover the bowl (a circle) or the interface (rects).
  const free = (r: Rect) => {
    if (keep.some((q) => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y)) return false;
    if (bowl) {
      const nx = Math.max(r.x, Math.min(bowl.x, r.x + r.w)), ny = Math.max(r.y, Math.min(bowl.y, r.y + r.h));
      if (Math.hypot(nx - bowl.x, ny - bowl.y) < bowl.r + 12) return false;
    }
    // Must be at least half on screen and below the backsplash.
    const visW = Math.min(r.x + r.w, W) - Math.max(r.x, 0), visH = Math.min(r.y + r.h, H) - Math.max(r.y, 0);
    return visW > r.w * 0.5 && visH > r.h * 0.5 && r.y >= splash + 3;
  };
  const place = (w: number, h: number, candidates: [number, number][], draw: (x: number, y: number) => void): Rect | null => {
    for (const [x, yy] of candidates) {
      const r = { x: Math.round(x), y: Math.round(yy), w, h };
      if (free(r)) {
        draw(r.x, r.y);
        keep.push({ x: r.x - 3, y: r.y - 3, w: w + 6, h: h + 6 });
        return r;
      }
    }
    return null;
  };
  const top = splash + 6;
  const placeProp = (p: Prop, candidates: [number, number][]) =>
    place(p.bounds.w, p.bounds.h, candidates, (x, yy) => drawProp(ctx, p, x - p.bounds.x, yy - p.bounds.y));

  // The soup spoon rests beside the bowl (placed first so nothing takes its spot).
  // On narrow screens it lies flat on the counter above or below the bowl instead.
  // Only beside the full-size gameplay bowl: next to the small title preview it looks oversized.
  let spoonAt: Rect | null = null;
  if (bowl && bowl.r >= 60) {
    const upright = cached(spoon, 78, 0.12);
    const ub = upright.bounds;
    spoonAt = placeProp(upright, [
      [bowl.x + bowl.r + 14, bowl.y - ub.h / 2],
      [bowl.x + bowl.r + 24, bowl.y - ub.h / 2 + 8],
      [bowl.x - bowl.r - 14 - ub.w, bowl.y - ub.h / 2],
    ]);
    if (!spoonAt) {
      const flat = cached(spoon, 70, -1.42);
      const fb = flat.bounds;
      spoonAt = placeProp(flat, [
        [bowl.x - fb.w / 2 + 10, bowl.y - bowl.r - 14 - fb.h],
        [bowl.x - fb.w / 2 + 10, bowl.y + bowl.r + 14],
      ]);
    }
  }

  // Top left: tomatoes on the vine, a garlic bulb and a loose clove.
  const t1 = cached(tomato, 19, 0.4), t2 = cached(tomato, 17, 1.7), t3 = cached(tomato, 15, 2.9);
  place(92, 70, [[-6, top], [-14, top + 10], [-20, top + 30], [-38, top], [-44, top + 8]], (x, yy) => {
    const a: [number, number] = [x + 4, yy + 8], b: [number, number] = [x + 38, yy + 2], c: [number, number] = [x + 34, yy + 34];
    drawProp(ctx, t3, c[0], c[1]);
    drawProp(ctx, t2, b[0], b[1]);
    drawProp(ctx, t1, a[0], a[1]);
    const ca: [number, number] = [a[0] + t1.w / 2 - 1, a[1] + t1.h / 2 - 1];
    const cb: [number, number] = [b[0] + t2.w / 2 - 1, b[1] + t2.h / 2 - 1];
    const cc: [number, number] = [c[0] + t3.w / 2 - 1, c[1] + t3.h / 2 - 1];
    // One branching vine: short stalks from each calyx join a main stem leaving to the right.
    const hub: [number, number] = [x + 66, yy + 30];
    vine(ctx, [ca, [ca[0] + 10, ca[1] - 4], [cb[0] - 8, cb[1] + 8], [hub[0] - 10, hub[1] - 2], hub]);
    vine(ctx, [cb, [cb[0] + 6, cb[1] + 4], hub]);
    vine(ctx, [cc, [cc[0] + 8, cc[1] - 6], hub]);
    vine(ctx, [hub, [hub[0] + 8, hub[1] - 2], [hub[0] + 16, hub[1] - 8], [hub[0] + 20, hub[1] - 16]], 2);
  });
  const bulb = cached(garlic, 13);
  place(bulb.w + 18, bulb.h + 10, [[8, top + 78], [70, top + 10], [6, top + 110], [W - 64, top + 80]], (x, yy) => {
    drawProp(ctx, cached(garlicClove, 16, 0.9), x + bulb.w - 6, yy + bulb.h - 12);
    drawProp(ctx, bulb, x, yy);
  });

  // Top right: salt and pepper.
  place(16, 16, [[W - 24, top + 2], [W - 26, top + 34]], (x, yy) => shaker(ctx, x + 7, yy + 7, false));
  place(16, 16, [[W - 44, top + 8], [W - 24, top + 54]], (x, yy) => shaker(ctx, x + 7, yy + 7, true));

  // Bottom left: cutting board with a halved tomato, a chef's knife and chopped basil.
  const boardP = cached(cuttingBoard, 124, 78);
  const knifeP = cached(knife, 84, -0.32);
  const halfP = cached(tomatoHalf, 14, 0.5);
  place(boardP.w, boardP.h, [[-16, H - 70], [-24, H - 64], [-30, H - 56], [-16, H - 150]], (x, yy) => {
    drawProp(ctx, boardP, x, yy);
    for (let i = 0; i < 26; i++) {
      const hx = x + 54 + rng.int(40), hy = yy + 12 + rng.int(28);
      ctx.fillStyle = i % 3 === 0 ? '#5E8A36' : i % 3 === 1 ? '#335E22' : '#244618';
      ctx.fillRect(hx, hy, 2, i % 2 ? 1 : 2);
    }
    drawProp(ctx, halfP, x + 26, yy + 10);
    drawProp(ctx, cached(tomatoHalf, 12, 2.1), x + 46, yy + 30);
    drawProp(ctx, knifeP, x + 18, yy + 4);
  });

  // Bottom right: slices of crusty bread and a basil sprig.
  const slice1 = cached(breadSlice, 40, 32, 0.25), slice2 = cached(breadSlice, 38, 30, -0.15);
  place(78, 64, [[W - 74, H - 62], [W - 70, H - 56], [W - 76, H - 120]], (x, yy) => {
    drawProp(ctx, slice2, x + 26, yy + 18);
    drawProp(ctx, slice1, x, yy);
  });
  // A basil sprig: leaves in pairs along a stem, smaller toward the tip.
  place(60, 56, [[W - 130, H - 58], [W - 60, H - 128], [W - 124, H - 110], [W - 64, top + 74]], (x, yy) => {
    const stem: [number, number][] = [[x + 10, yy + 54], [x + 20, yy + 40], [x + 30, yy + 26], [x + 38, yy + 12], [x + 42, yy + 4]];
    vine(ctx, stem, 2);
    const pairs: [number, number, number][] = [[1, 20, 0.95], [2, 17, 0.85], [3, 13, 0.7]];
    for (const [i, len, s] of pairs) {
      const [sx, sy] = stem[i];
      const dir = Math.atan2(stem[i + 1][1] - sy, stem[i + 1][0] - sx);
      for (const side of [-1, 1]) {
        const a = dir + side * 1.05;
        const p = cached(leaf, len, len * 0.3 * s + 1.5, a);
        drawProp(ctx, p, sx - p.w / 2, sy - p.h / 2);
      }
    }
    const tip = cached(leaf, 11, 4, -1.2);
    drawProp(ctx, tip, x + 42 - tip.w / 2, yy + 4 - tip.h / 2);
  });

  drawVignette(ctx, W, H);

  const out = canvas.getContext('2d')!;
  out.imageSmoothingEnabled = false;
  out.drawImage(art, 0, 0, W * L.scale, H * L.scale);
  return { spoon: spoonAt && { x: spoonAt.x * k, y: spoonAt.y * k, w: spoonAt.w * k, h: spoonAt.h * k } };
}

/** Ordered-dither vignette: no smooth gradients. */
let vignette: { W: number; H: number; level: Uint8Array } | null = null;
const VIGNETTE = [1, 0.82, 0.66, 0.52];

function drawVignette(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  if (!vignette || vignette.W !== W || vignette.H !== H) {
    const level = new Uint8Array(W * H);
    const cx = W / 2, cy = H * 0.52, maxR = Math.hypot(cx, cy);
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const v = Math.hypot(i - cx, j - cy) / maxR;
        const t = Math.max(0, (v - 0.5) / 0.5);
        level[j * W + i] = Math.max(0, Math.min(3, Math.floor(t * 3 + BAYER4[j & 3][i & 3])));
      }
    vignette = { W, H, level };
  }
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data, level = vignette.level;
  for (let q = 0; q < level.length; q++) {
    if (!level[q]) continue;
    const f = VIGNETTE[level[q]], p = q * 4;
    d[p] *= f; d[p + 1] *= f; d[p + 2] *= f;
  }
  ctx.putImageData(img, 0, 0);
}

