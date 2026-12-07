// Versioned game rules. Anything that changes ranked outcomes lives here.
// Bump RULES_VERSION whenever a value below changes, so ranked results stay comparable.

export const RULES_VERSION = 2;
export const DICTIONARY_FILE = 'data/words-v1.txt'; // served from public/, resolved against the site base URL

// ---- Round ----
export const GAME_SECONDS = 90;
export const LETTER_COUNT = 70;
export const MIN_WORD_LENGTH = 3;

// ---- Bowl geometry (art pixels; the simulation uses the same units) ----
export const LETTER_RADIUS = 5.6; // collision footprint of one pasta letter
export const CONTAIN_RADIUS = 71; // letters' footprints stay fully inside this circle (70 letters ≈ 43% coverage)
export const BROTH_RADIUS = 74; // visible broth
export const RIM_OUTER_RADIUS = 87; // outer edge of the ceramic rim
export const BUFFER_SIZE = 188; // low-res art buffer for the bowl
export const BOWL_CX = 92;
export const BOWL_CY = 92;

// ---- Physics ----
export const PHYSICS = {
  dt: 1 / 60,
  restitution: 0.22,
  restitutionThreshold: 0.8, // px/s approach speed below which contacts don't bounce
  friction: 0.04,
  wallFriction: 0.05,
  fluidDrag: 3.0, // 1/s. Velocity relaxes toward the local current (~frictionAir 0.05 per step)
  angularDrag: 2.4, // 1/s
  uprightStiffness: 2.6, // keel torque keeping letters readable
  maxAngle: 0.6, // rad
  maxAngularVelocity: 2.5,
  shapeTorque: 0.16, // off-centre collision torque from the letter's non-circular shape
  velocityIterations: 8,
  positionIterations: 4,
  slop: 0.04,
  correction: 0.8,
  maxCorrection: 0.6,
};

// ---- Liquid currents (px/s at SIMMER) ----
export const FLOW = {
  swirl: 5.5,
  eddy: 10,
  eddyRadius: 26,
  turbulence: 3.8,
  turbulenceFreq: 0.04,
  turbulenceSpeed: 0.08,
  convergence: 0.9,
  convergenceFreq: 0.022,
  wallPush: 4.2,
  wallZone: 0.74, // normalised radius where the inward rim current begins
  centerPull: 0.6, // inward pull in the middle of the bowl, scaled by heat², offsets centrifugal drift
};

// ---- Slow motion ----
export const SLOWMO_SCALE = 0.1;
export const SLOWMO_RELEASE_SECONDS = 0.2; // real-time ease back to full speed

// ---- Temperature phases (driven by the real-time game clock) ----
export interface Phase {
  name: string;
  start: number;
  motion: number;
}
export const PHASES: Phase[] = [
  { name: 'SIMMER', start: 0, motion: 1.0 },
  { name: 'BOIL', start: 30, motion: 1.3 },
  { name: 'ROLLING BOIL', start: 60, motion: 1.6 },
];
export const PHASE_RAMP_SECONDS = 3;

export function phaseIndexAt(elapsed: number): number {
  let idx = 0;
  for (let i = 0; i < PHASES.length; i++) if (elapsed >= PHASES[i].start) idx = i;
  return idx;
}

/** Smoothly ramped motion multiplier, so phases never inject energy abruptly. */
export function motionAt(elapsed: number): number {
  let m = PHASES[0].motion;
  for (let i = 1; i < PHASES.length; i++) {
    const k = smoothstep(PHASES[i].start, PHASES[i].start + PHASE_RAMP_SECONDS, elapsed);
    m += (PHASES[i].motion - PHASES[i - 1].motion) * k;
  }
  return m;
}

// ---- Scoring ----
const BASE_POINTS: Record<number, number> = { 3: 30, 4: 60, 5: 100, 6: 175, 7: 275, 8: 425, 9: 600 };
export function basePoints(length: number): number {
  if (length < MIN_WORD_LENGTH) return 0;
  if (length >= 10) return 1000;
  return BASE_POINTS[length];
}

export const HARD_LETTERS = 'JQXZ';
export const TRICKY_LETTERS = 'KVWY';
export function letterBonus(word: string): number {
  let b = 0;
  for (const ch of word.toUpperCase()) {
    if (HARD_LETTERS.includes(ch)) b += 30;
    else if (TRICKY_LETTERS.includes(ch)) b += 15;
  }
  return b;
}

export const RARITY = [
  { name: 'COMMON', mult: 1.0 },
  { name: 'UNCOMMON', mult: 1.1 },
  { name: 'RARE', mult: 1.25 },
  { name: 'LEGENDARY', mult: 1.5 },
] as const;

export const COMBO_WINDOW_SECONDS = 6;
export const COMBO_MULTIPLIERS = [1.0, 1.5, 2.0, 2.5, 3.0];
export const COMBO_MESSAGES: Record<number, string> = {
  2: 'HEATING UP!',
  3: "YOU'RE COOKING!",
  4: 'FULL BOIL!',
  5: 'CHEF MODE!',
};
export const GOLDEN_BONUS = 1000;
export const GOLDEN_MIN = 6;
export const GOLDEN_MAX = 9;

/** Heat past the usual five levels (a kitchen upgrade) adds a whole ×1 for each word: ×4, ×5 and on. */
export function comboMultiplier(level: number): number {
  if (level <= 0) return 1;
  const top = COMBO_MULTIPLIERS.length;
  return level > top ? COMBO_MULTIPLIERS[top - 1] + level - top : COMBO_MULTIPLIERS[level - 1];
}

export interface WordScore {
  base: number;
  bonus: number;
  rarity: number;
  rarityMult: number;
  comboMult: number;
  golden: boolean;
  /** Golden letters (a kitchen upgrade) in the word. */
  goldLetters: number;
  /** Flat extra points from a kitchen upgrade. Only Double Points multiplies them. */
  salt: number;
  /** Served during Double Points. */
  double: boolean;
  total: number;
}

/** Points multiplier for a word: one golden letter doubles it, two triple it, and so on. */
export const goldMultiplier = (goldLetters: number) => 1 + goldLetters;

export function scoreWord(word: string, rarity: number, comboLevel: number, golden: boolean, goldLetters = 0, salt = 0, double = false): WordScore {
  const base = basePoints(word.length);
  const bonus = letterBonus(word);
  const rarityMult = RARITY[rarity].mult;
  const comboMult = comboMultiplier(comboLevel);
  const total = (Math.round((base + bonus) * rarityMult * comboMult) * goldMultiplier(goldLetters) + salt) * (double ? 2 : 1) + (golden ? GOLDEN_BONUS : 0);
  return { base, bonus, rarity, rarityMult, comboMult, golden, goldLetters, salt, double, total };
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
