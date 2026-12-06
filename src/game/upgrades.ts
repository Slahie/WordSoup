// Kitchen upgrades, bought with croutons. They apply to every bowl after the day's first (the Daily
// Bowl, which stays the same for everyone). The server stores each bowl's levels when it issues the
// bowl and replays the bowl with exactly those levels, so this file is shared by game and verifier.
// Prices and the crouton formula are enforced in SQL (202612060001_croutons.sql): keep them in step.

import { COMBO_WINDOW_SECONDS, GAME_SECONDS } from './rules';

export type UpgradeId = 'pot' | 'simmer' | 'stove' | 'basket';
export type Upgrades = Record<UpgradeId, number>;

export const NO_UPGRADES: Readonly<Upgrades> = Object.freeze({ pot: 0, simmer: 0, stove: 0, basket: 0 });
export const MAX_LEVEL = 5;
/** Croutons for level 1, 2, 3, 4 and 5 of any upgrade. */
export const PRICES = [2, 5, 10, 20, 40] as const;

const POT_SECONDS = 5;
const SIMMER_STEP = 0.06;
const STOVE_SECONDS = 1;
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
    id: 'pot', name: 'Bigger Pot', blurb: '5 more seconds to play, every level.',
    effect: (l) => `${GAME_SECONDS + l * POT_SECONDS} seconds per game`,
  },
  {
    id: 'simmer', name: 'Low Flame', blurb: 'The soup swirls a little slower, so letters are easier to catch.',
    effect: (l) => l ? `Soup ${Math.round(l * SIMMER_STEP * 100)}% slower` : 'Normal speed',
  },
  {
    id: 'stove', name: 'Warm Stove', blurb: 'Your hot streak waits 1 second longer for your next word.',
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
  return { pot: level(source.pot), simmer: level(source.simmer), stove: level(source.stove), basket: level(source.basket) };
}

/** Length of a bowl in seconds. */
export const gameSeconds = (u: Upgrades) => GAME_SECONDS + u.pot * POT_SECONDS;
/** Multiplies the soup's motion: exactly 1 without the upgrade, so other bowls are untouched. */
export const flowScale = (u: Upgrades) => 1 - u.simmer * SIMMER_STEP;
export const comboWindow = (u: Upgrades) => COMBO_WINDOW_SECONDS + u.stove * STOVE_SECONDS;
