import type { RunSummary } from '../game/session';

// Personal bests on this device, for play without a connection. The server keeps the real ones.

interface Bests { bestDaily?: number; bestTime?: number } // bestDaily: the best score; the name is what saved games use

const KEY = 'wordsoup:progress:v1';

function load(): Bests {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Bests;
  } catch {
    return {};
  }
}

export const bestScore = (): number => load().bestDaily ?? 0;
/** Fastest speedrun in ms, or null before the first one. */
export const bestTime = (): number | null => load().bestTime ?? null;

/** Saves a finished bowl's score or time if it is the best yet. Returns whether it was. */
export function recordBest(summary: RunSummary, speedrun: boolean): boolean {
  if (summary.automated) return false; // bot runs never touch player progress
  const bests = load();
  if (speedrun) {
    if (!summary.time || summary.time >= (bests.bestTime ?? Infinity)) return false;
    bests.bestTime = summary.time;
  } else {
    if (summary.score <= (bests.bestDaily ?? 0)) return false;
    bests.bestDaily = summary.score;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(bests));
  } catch {
    /* storage may be unavailable */
  }
  return true;
}
