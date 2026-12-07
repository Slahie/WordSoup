// Kitchen upgrades, bought with croutons. There is no top level. They apply to every bowl after the day's
// first (the Daily Bowl, which stays the same for everyone). The server stores each bowl's levels when it
// issues the bowl and replays the bowl with exactly those levels, so this file is shared by game and verifier.
// Prices and the crouton formula are enforced in SQL (202612060003_endless_upgrades.sql): keep them in step.

import { COMBO_MULTIPLIERS, COMBO_WINDOW_SECONDS, comboMultiplier } from './rules';

export type UpgradeId = 'golden' | 'simmer' | 'stove' | 'salt' | 'pepper';
export type Upgrades = Record<UpgradeId, number>;

export const NO_UPGRADES: Readonly<Upgrades> = Object.freeze({ golden: 0, simmer: 0, stove: 0, salt: 0, pepper: 0 });

// Tuned with simulated players: a golden letter or a stove level is worth a few percent more score, at any level.
/** How many times slower the soup moves. Always a little slower, never still. */
const slowness = (level: number) => (10 + level) / 10;
const streakSeconds = (level: number) => COMBO_WINDOW_SECONDS + level / 5;
const SALT_POINTS = 5;

export interface UpgradeInfo {
  id: UpgradeId;
  name: string;
  /** What it does, in plain words. */
  blurb: string;
  /** What the player has at a level (0 = not bought). Shown as "now ▶ next", so keep it short. */
  effect: (level: number) => string;
}

export const UPGRADES: readonly UpgradeInfo[] = [
  {
    id: 'golden', name: 'Golden Letters', blurb: 'One golden letter doubles a word. Two triple it!',
    effect: (l) => `${l.toLocaleString()} per game`,
  },
  {
    id: 'simmer', name: 'Low Flame', blurb: 'Slower soup, so letters are easier to catch.',
    effect: (l) => l ? `${slowness(l).toFixed(1)}× slower` : 'Normal',
  },
  {
    id: 'stove', name: 'Warm Stove', blurb: 'Your hot streak waits longer for your next word.',
    effect: (l) => `${streakSeconds(l).toFixed(1)} seconds`,
  },
  {
    id: 'salt', name: 'Salt Shaker', blurb: 'Every word scores extra points.',
    effect: (l) => `+${(l * SALT_POINTS).toLocaleString()} per word`,
  },
  {
    id: 'pepper', name: 'Hot Pepper', blurb: 'Raises your top heat. Keep a streak going to reach it!',
    effect: (l) => `Up to ×${comboMultiplier(COMBO_MULTIPLIERS.length + l)}`,
  },
];

/**
 * Croutons for the level after `level`: 2, 6, 12, 22, 36, 54 and on upward for good. Top heat multiplies everything
 * else, so the Hot Pepper is something to save for: 100, 300, 900, 2,700.
 */
export const priceOf = (id: UpgradeId, level: number) => id === 'pepper' ? 100 * 3 ** level : (level + 1) * (level + 2) + Math.floor(level ** 3 / 10);

/** Whole-number levels; anything else counts as not bought. */
export function cleanUpgrades(raw: unknown): Upgrades {
  const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const level = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : 0;
  return {
    golden: level(source.golden), simmer: level(source.simmer), stove: level(source.stove), salt: level(source.salt), pepper: level(source.pepper),
  };
}

/** Multiplies the soup's motion: exactly 1 without the upgrade, so other bowls are untouched. */
export const flowScale = (u: Upgrades) => 1 / slowness(u.simmer);
export const comboWindow = (u: Upgrades) => streakSeconds(u.stove);
/** The highest heat level a streak can climb to. */
export const topHeat = (u: Upgrades) => COMBO_MULTIPLIERS.length + u.pepper;
/** Added after heat and golden letters, so it helps short words most and never snowballs. */
export const saltPoints = (u: Upgrades) => u.salt * SALT_POINTS;

/** Points for each crouton. */
export const CROUTON_POINTS = 500;
/** Croutons a score has earned so far. */
export const croutonsSoFar = (score: number) => Math.floor(score / CROUTON_POINTS);
