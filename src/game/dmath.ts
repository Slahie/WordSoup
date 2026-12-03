/**
 * Deterministic math for the simulation.
 *
 * The server verifies a ranked run by replaying it, so the physics must produce bit-identical results in
 * every JavaScript engine. JavaScript only pins down + - * / and Math.sqrt (IEEE 754, correctly rounded);
 * Math.sin, cos, exp, atan2 and hypot are "implementation-approximated" and really do differ between
 * Chrome, Node, Firefox and Safari. The bowl's physics amplifies a last-bit difference about tenfold
 * every five seconds, so by the boil the letters a player sees can be 20-100 px from where the server
 * replays them, and late words fail verification.
 *
 * These ports of FreeBSD msun (fdlibm) use only exactly specified operations, so they return the same
 * bits everywhere, within about 1 ulp of the true value. Use them for anything that feeds the simulation,
 * tile picking or scoring; rendering may keep using Math.
 */

// ---- sin / cos -------------------------------------------------------------------------------------

const S1 = -1.66666666666666324348e-01, S2 = 8.33333333332248946124e-03, S3 = -1.98412698298579493134e-04,
  S4 = 2.75573137070700676789e-06, S5 = -2.50507602534068634195e-08, S6 = 1.58969099521155010221e-10;
const C1 = 4.16666666666666019037e-02, C2 = -1.38888888888741095749e-03, C3 = 2.48015872894767294178e-05,
  C4 = -2.75573143513906633035e-07, C5 = 2.08757232129817482790e-09, C6 = -1.13596475577881948265e-11;

/** sin(x + y) for |x + y| <= pi/4, y the tail of x. */
function kernelSin(x: number, y: number): number {
  const z = x * x, v = z * x;
  const r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  return x - ((z * (0.5 * y - v * r) - y) - v * S1);
}

/** cos(x + y) for |x + y| <= pi/4, y the tail of x. */
function kernelCos(x: number, y: number): number {
  const z = x * x, w = z * z;
  const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
  const hz = 0.5 * z, one = 1 - hz;
  return one + (((1 - one) - hz) + (z * r - x * y));
}

const INV_PIO2 = 6.36619772367581382433e-01;
const PIO2_1 = 1.57079632673412561417e+00, PIO2_1T = 6.07710050650619224932e-11;
const PIO2_2 = 6.07710050630396597660e-11, PIO2_2T = 2.02226624879595063154e-21;
const PIO2_3 = 2.02226624871116645580e-21, PIO2_3T = 8.47842766036889956997e-32;
const reduced = { n: 0, hi: 0, lo: 0 };

/** x = n * pi/2 + (hi + lo) with |hi + lo| <= ~pi/4. Exact Cody-Waite steps for |x| up to ~1.6e6. */
function reducePio2(x: number): typeof reduced {
  const fn = Math.round(x * INV_PIO2);
  let r = x - fn * PIO2_1;
  let w = fn * PIO2_1T;
  // Two more correction terms, always applied: removes cancellation for x near a multiple of pi/2.
  let t = r;
  w = fn * PIO2_2;
  r = t - w;
  w = fn * PIO2_2T - ((t - r) - w);
  t = r;
  w = fn * PIO2_3;
  r = t - w;
  w = fn * PIO2_3T - ((t - r) - w);
  const hi = r - w;
  reduced.n = fn;
  reduced.hi = hi;
  reduced.lo = (r - hi) - w;
  return reduced;
}

const PIO4 = 0.7853981633974483;

export function dsin(x: number): number {
  if (x > -PIO4 && x < PIO4) return kernelSin(x, 0);
  if (!Number.isFinite(x)) return NaN;
  const { n, hi, lo } = reducePio2(x);
  switch (n & 3) {
    case 0: return kernelSin(hi, lo);
    case 1: return kernelCos(hi, lo);
    case 2: return -kernelSin(hi, lo);
    default: return -kernelCos(hi, lo);
  }
}

export function dcos(x: number): number {
  if (x > -PIO4 && x < PIO4) return kernelCos(x, 0);
  if (!Number.isFinite(x)) return NaN;
  const { n, hi, lo } = reducePio2(x);
  switch (n & 3) {
    case 0: return kernelCos(hi, lo);
    case 1: return -kernelSin(hi, lo);
    case 2: return -kernelCos(hi, lo);
    default: return kernelSin(hi, lo);
  }
}

// ---- exp -------------------------------------------------------------------------------------------

const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10, INV_LN2 = 1.44269504088896338700e+00;
const P1 = 1.66666666666666019037e-01, P2 = -2.77777777770155933842e-03, P3 = 6.61375632143793436117e-05,
  P4 = -1.65339022054652515390e-06, P5 = 4.13813679705723846039e-08;
const scaleBits = new Float64Array(1);
const scaleWords = new Uint32Array(scaleBits.buffer);
const HIGH = new Uint8Array(new Float64Array([1]).buffer)[7] === 0x3f ? 1 : 0; // index of the exponent word

/** Exactly 2^k for -1022 <= k <= 1023, built from its bits once. */
const POW2 = new Float64Array(2046);
for (let k = -1022; k <= 1023; k++) {
  scaleWords[HIGH] = (k + 1023) << 20;
  scaleWords[1 - HIGH] = 0;
  POW2[k + 1022] = scaleBits[0];
}
const pow2 = (k: number) => POW2[k + 1022];

export function dexp(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (x > 709.782712893383973096) return Infinity;
  if (x < -745.13321910194110842) return 0;
  if (Math.abs(x) < 3.725290298461914e-9) return 1 + x;
  const k = Math.round(x * INV_LN2);
  const hi = x - k * LN2_HI, lo = k * LN2_LO;
  const r = hi - lo;
  const t = r * r;
  const c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  const y = 1 - ((lo - (r * c) / (2 - c)) - hi);
  if (k >= -1021) return k > 1023 ? y * pow2(1023) * pow2(k - 1023) : y * pow2(k);
  return y * pow2(k + 1000) * pow2(-1000); // subnormal result
}

// ---- atan / atan2 ----------------------------------------------------------------------------------

const ATAN_HI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00];
const ATAN_LO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01,
  9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02,
  4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02];

export function datan(x: number): number {
  if (Number.isNaN(x)) return NaN;
  const negative = x < 0;
  let ax = Math.abs(x);
  if (ax >= 7.378697629483821e19) return negative ? -(ATAN_HI[3] + ATAN_LO[3]) : ATAN_HI[3] + ATAN_LO[3];
  let id = -1;
  if (ax < 0.4375) {
    if (ax < 7.450580596923828e-9) return x;
    ax = x;
  } else if (ax < 1.1875) {
    if (ax < 0.6875) { id = 0; ax = (2 * ax - 1) / (2 + ax); } else { id = 1; ax = (ax - 1) / (ax + 1); }
  } else if (ax < 2.4375) {
    id = 2; ax = (ax - 1.5) / (1 + 1.5 * ax);
  } else {
    id = 3; ax = -1 / ax;
  }
  const z = ax * ax, w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  if (id < 0) return ax - ax * (s1 + s2);
  const result = ATAN_HI[id] - ((ax * (s1 + s2) - ATAN_LO[id]) - ax);
  return negative ? -result : result;
}

const PI = 3.1415926535897931160e+00, PI_LO = 1.2246467991473531772e-16;

export function datan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  const yNegative = y < 0 || Object.is(y, -0);
  const xNegative = x < 0 || Object.is(x, -0);
  if (x === 1) return datan(y);
  if (y === 0) return xNegative ? (yNegative ? -PI : PI) : y;
  if (x === 0) return yNegative ? -PI / 2 : PI / 2;
  if (!Number.isFinite(x)) {
    if (!Number.isFinite(y)) return (yNegative ? -1 : 1) * (xNegative ? 3 * PI / 4 : PI / 4);
    return xNegative ? (yNegative ? -PI : PI) : (yNegative ? -0 : 0);
  }
  if (!Number.isFinite(y)) return yNegative ? -PI / 2 : PI / 2;
  const ratio = Math.abs(y / x);
  let z: number;
  if (ratio > 1.152921504606847e18) z = PI / 2 + 0.5 * PI_LO;
  else if (xNegative && ratio < 8.673617379884035e-19) z = 0;
  else z = datan(ratio);
  if (!xNegative) return yNegative ? -z : z;
  return yNegative ? (z - PI_LO) - PI : PI - (z - PI_LO);
}

// ---- hypot -----------------------------------------------------------------------------------------

/** sqrt(x² + y²): exact operations only. The game's distances never come near overflow. */
export function dhypot(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}
