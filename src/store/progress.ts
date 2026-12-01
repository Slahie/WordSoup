import { previousDateKey } from '../game/daily';
import type { RunSummary } from '../game/session';

// Local player progress. The official daily result is written once and never
// replaced by practice replays.

export interface DailyRecord {
  dateKey: string;
  bowl: number;
  summary: RunSummary;
  playedAt: string;
  seed?: number;
  unfinished?: boolean; // the official attempt was started but never completed
}

interface Progress {
  daily: Record<string, DailyRecord>;
  bestDaily: number;
  streak: { last: string | null; count: number };
  bestStreak: number;
}

const KEY = 'wordsoup:progress:v1';

function load(): Progress {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as Progress;
  } catch {
    /* ignore */
  }
  return { daily: {}, bestDaily: 0, streak: { last: null, count: 0 }, bestStreak: 0 };
}

function save(p: Progress): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage may be unavailable */
  }
}

export function getDailyRecord(dateKey: string): DailyRecord | null {
  return load().daily[dateKey] ?? null;
}

export function hasPlayedDaily(dateKey: string): boolean {
  return !!load().daily[dateKey];
}

export interface RecordOutcome {
  previousBest: number;
  newBest: boolean;
  streak: number;
}

/**
 * The official attempt counts from the moment it starts: leaving mid-game
 * can't be used to preview the bowl and then retry it.
 */
export function markDailyStarted(dateKey: string, bowl: number, empty: RunSummary, seed?: number): void {
  if (empty.automated) return; // bot runs never touch player progress
  const p = load();
  if (p.daily[dateKey]) return;
  p.daily[dateKey] = { dateKey, bowl, summary: empty, seed, playedAt: new Date().toISOString(), unfinished: true };
  save(p);
}

/** Saves the official result for a day. Returns null if that day already has a finished one. */
export function recordDaily(dateKey: string, bowl: number, summary: RunSummary, seed?: number): RecordOutcome | null {
  if (summary.automated) return null; // bot runs never touch player progress
  const p = load();
  if (p.daily[dateKey] && !p.daily[dateKey].unfinished) return null;
  const previousBest = p.bestDaily;
  p.daily[dateKey] = { dateKey, bowl, summary, seed, playedAt: new Date().toISOString() };
  p.bestDaily = Math.max(p.bestDaily, summary.score);
  if (p.streak.last === previousDateKey(dateKey)) p.streak.count += 1;
  else if (p.streak.last !== dateKey) p.streak.count = 1;
  p.streak.last = dateKey;
  p.bestStreak = Math.max(p.bestStreak, p.streak.count);
  save(p);
  return { previousBest, newBest: summary.score > previousBest, streak: p.streak.count };
}

export function personalBest(): number {
  return load().bestDaily;
}

/** Streak as of today: still alive if the last official play was today or yesterday. */
export function currentStreak(todayKey: string): number {
  const { streak } = load();
  if (streak.last === todayKey || streak.last === previousDateKey(todayKey)) return streak.count;
  return 0;
}
