import { HARD_LETTERS } from '../game/rules';

// Highlight quality. Each moment is rated on six factors (0..1) and combined
// with a "noisy OR": one exceptional factor is enough for a strong moment, and
// several good ones stack. Weights are user-configurable in Soup Studio.

export interface QualityWeights {
  length: number;
  rarity: number;
  points: number;
  multiplier: number;
  timing: number;
  entertainment: number;
}

// Calibrated so a single strong factor scores ~50-60, two strong factors ~80, and only stacked
// exceptional moments (a last-second legendary 10-letter word) reach the 90s.
export const DEFAULT_WEIGHTS: QualityWeights = {
  length: 0.55,
  rarity: 0.45,
  points: 0.5,
  multiplier: 0.35,
  timing: 0.6,
  entertainment: 0.45,
};

export interface WordFacts {
  word: string;
  tier: number;
  points: number;
  comboLevel: number; // level this word was scored at (1..5)
  comboUp: boolean;
  golden: boolean;
  fun: boolean;
  timeLeft: number; // seconds left on the clock when served
  rapid: number; // valid words served in the 6 s up to and including this one
}

export type Factors = Record<keyof QualityWeights, number>;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const RARITY_FACTOR = [0, 0.2, 0.6, 1];

export function hardLetterCount(word: string): number {
  let n = 0;
  for (const ch of word.toUpperCase()) if (HARD_LETTERS.includes(ch)) n++;
  return n;
}

export function wordFactors(f: WordFacts): Factors {
  const len = f.word.length;
  const hard = hardLetterCount(f.word);
  let entertainment = 0;
  if (f.golden) entertainment = 1;
  else if (f.fun) entertainment = 0.75;
  if (hard) entertainment = Math.max(entertainment, Math.min(0.65, 0.35 + 0.15 * hard));
  if (f.rapid >= 4) entertainment = Math.max(entertainment, Math.min(0.8, 0.4 + 0.1 * (f.rapid - 3)));
  let multiplier = 0;
  if (f.comboLevel >= 5) multiplier = f.comboUp ? 1 : 0.25;
  else if (f.comboLevel === 4) multiplier = f.comboUp ? 0.4 : 0.15;
  // Curves saturate only at genuinely rare feats (14 letters, 6,000 points, the final 1.5 s), so a strong
  // bot's everyday long words don't all score 100.
  return {
    length: clamp01(Math.pow(Math.max(0, len - 5) / 9, 1.5)),
    rarity: RARITY_FACTOR[f.tier] ?? 0,
    points: clamp01(Math.log(Math.max(1, f.points) / 500) / Math.log(12) + (f.golden ? 0.25 : 0)),
    multiplier,
    timing: f.timeLeft < 1.5 ? 1 : f.timeLeft < 3 ? 0.6 : f.timeLeft < 5 ? 0.25 : 0,
    entertainment,
  };
}

/** 0..100. */
export function combineQuality(factors: Factors, w: QualityWeights): number {
  let miss = 1;
  for (const k of Object.keys(factors) as (keyof QualityWeights)[]) miss *= 1 - clamp01(w[k]) * clamp01(factors[k]);
  return Math.round((1 - miss) * 1000) / 10;
}

/** A round's final score as a moment of its own (big totals make good "can you beat this?" clips). */
export function finalScoreFactor(score: number): number {
  return clamp01((score - 6000) / 22000);
}
