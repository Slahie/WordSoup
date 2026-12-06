// Kitchen upgrades, bought with croutons. They apply to every bowl after the day's first (the Daily
// Bowl, which stays the same for everyone). The server stores each bowl's levels when it issues the
// bowl and replays the bowl with exactly those levels, so this file is shared by game and verifier.
// Prices and the crouton formula are enforced in SQL (202612060001_croutons.sql): keep them in step.

import { COMBO_WINDOW_SECONDS } from './rules';

export type UpgradeId = 'golden' | 'simmer' | 'stove' | 'basket';
export type Upgrades = Record<UpgradeId, number>;

export const NO_UPGRADES: Readonly<Upgrades> = Object.freeze({ golden: 0, simmer: 0, stove: 0, basket: 0 });
export const MAX_LEVEL = 5;
/** Croutons for level 1, 2, 3, 4 and 5 of any upgrade. */
export const PRICES = [2, 5, 10, 20, 40] as const;

// Tuned with simulated players. A longer streak window is worth the most by far (it can keep ×3 heat going all
// game), so its steps are small.
const SIMMER_STEP = 0.08;
const STOVE_SECONDS = 0.5;
const BASKET_STEP = 0.2;

export interface UpgradeInfo {
  id: UpgradeId;
  name: string;
  /** What one level does, in plain words. */
  blurb: string;
  /** What the player has now, for a level (0 = not bought). */
  effect: (level: number) => string;
}

export const UPGRADES: readonly UpgradeInfo[] = [
  {
    id: 'golden', name: 'Golden Letters', blurb: 'Use a golden letter and your word scores double!',
    effect: (l) => l ? `${l} golden letter${l === 1 ? '' : 's'} per game` : 'No golden letters',
  },
  {
    id: 'simmer', name: 'Low Flame', blurb: 'The soup swirls a little slower, so letters are easier to catch.',
    effect: (l) => l ? `Soup ${Math.round(l * SIMMER_STEP * 100)}% slower` : 'Normal speed',
  },
  {
    id: 'stove', name: 'Warm Stove', blurb: 'Your hot streak waits longer for your next word.',
    effect: (l) => `${COMBO_WINDOW_SECONDS + l * STOVE_SECONDS} seconds to keep a streak`,
  },
  {
    id: 'basket', name: 'Bread Basket', blurb: '20% more croutons from every game.',
    effect: (l) => l ? `+${Math.round(l * BASKET_STEP * 100)}% croutons` : 'Normal croutons',
  },
];

export const priceOf = (level: number): number | null => level >= MAX_LEVEL ? null : PRICES[level];

/** Whole-number levels between 0 and MAX_LEVEL; anything else counts as not bought. */
export function cleanUpgrades(raw: unknown): Upgrades {
  const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const level = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_LEVEL ? v as number : 0;
  return { golden: level(source.golden), simmer: level(source.simmer), stove: level(source.stove), basket: level(source.basket) };
}

/** Multiplies the soup's motion: exactly 1 without the upgrade, so other bowls are untouched. */
export const flowScale = (u: Upgrades) => 1 - u.simmer * SIMMER_STEP;
export const comboWindow = (u: Upgrades) => COMBO_WINDOW_SECONDS + u.stove * STOVE_SECONDS;

/** Points for each crouton. */
export const CROUTON_POINTS = 500;
/** Croutons a score has earned so far. Every finished game pays at least 2, so a low score ends up with a little more. */
export const croutonsSoFar = (score: number, basket: number) => Math.floor(Math.floor(score / CROUTON_POINTS) * (5 + basket) / 5);
