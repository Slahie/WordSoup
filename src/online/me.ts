import { useEffect, useSyncExternalStore } from 'react';
import { currentSession, getProfile, onlineEnabled, type PlayerProfile } from './client';

/**
 * The signed-in player's profile, shared by the home screen, leaderboard and results.
 * Never creates a guest: players who haven't gone online yet simply have no profile.
 */
let value: PlayerProfile | null = null;
let fetchedAt = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const FRESH_MS = 60_000;

function set(next: PlayerProfile | null) {
  value = next;
  for (const fn of listeners) fn();
}

export function refreshMe(force = false): Promise<void> {
  if (!onlineEnabled) return Promise.resolve();
  if (!force && Date.now() - fetchedAt < FRESH_MS) return Promise.resolve();
  inflight ??= (async () => {
    try {
      const session = await currentSession();
      set(session ? await getProfile(session, 0) : null);
      fetchedAt = Date.now();
    } catch { /* keep the last known profile */ }
  })().finally(() => { inflight = null; });
  return inflight;
}

/** Share a profile that was just loaded elsewhere (the Account tab). */
export function rememberMe(profile: PlayerProfile) {
  fetchedAt = Date.now();
  set(profile);
}

/** Apply a fresh lifetime total straight from a verified result. */
export function noteLifetime(points: number) {
  if (value) set({ ...value, points });
}

export function useMe(): PlayerProfile | null {
  const me = useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    () => value,
  );
  useEffect(() => { void refreshMe(); }, []);
  return me;
}
