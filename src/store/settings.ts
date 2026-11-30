import { useSyncExternalStore } from 'react';

export interface Settings {
  scanlines: boolean;
  music: number; // 0..1
  sfx: number;
  ambient: number;
  muted: boolean;
  reducedMotion: boolean; // decorative motion only: physics is identical for fairness
  highContrast: boolean;
}

const KEY = 'wordsoup:settings:v1';

function defaults(): Settings {
  const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const contrast = typeof matchMedia !== 'undefined' && matchMedia('(prefers-contrast: more)').matches;
  return { scanlines: true, music: 0.45, sfx: 0.8, ambient: 0.6, muted: false, reducedMotion: reduce, highContrast: contrast };
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults(), ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return defaults();
}

let current = load();
const listeners = new Set<() => void>();

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* storage may be unavailable */
  }
  for (const fn of listeners) fn();
}

export function subscribeSettings(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribeSettings, getSettings);
}
