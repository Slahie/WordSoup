import { useEffect, useSyncExternalStore } from 'react';
import { currentSession, getProfile, onlineEnabled, type BowlResult, type KitchenState, type PlayerProfile } from './client';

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

/** Supabase keeps the session under this key (client.ts `storageKey`). */
const AUTH_KEY = 'wordsoup:auth';

export function noStoredSession(): boolean {
  try {
    return localStorage.getItem(AUTH_KEY) === null && !new URLSearchParams(location.search).has('code');
  } catch { return false; }
}

export function refreshMe(force = false): Promise<void> {
  if (!onlineEnabled) return Promise.resolve();
  if (!force && Date.now() - fetchedAt < FRESH_MS) return Promise.resolve();
  // Never been online in this browser: no profile, and no need to download the auth library to learn that.
  if (noStoredSession()) { set(null); return Promise.resolve(); }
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

/** Apply the totals a verified bowl brought the player to. */
export function noteResult(r: BowlResult) {
  if (!value) { void refreshMe(true); return; }
  const kitchen = value.kitchen && { ...value.kitchen, croutons: r.balance };
  set({ ...value, points: r.lifetime, today: r.today, kitchen, ...(r.time ? { bestTime: r.best } : { best: r.best }) });
}

/** Apply the kitchen as a purchase left it. */
export function noteKitchen(kitchen: KitchenState) {
  if (value) set({ ...value, kitchen });
}

/** `refresh: false` reads what is already known without asking the server (the title screen). */
export function useMe(refresh = true): PlayerProfile | null {
  const me = useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    () => value,
  );
  useEffect(() => { if (refresh) void refreshMe(); }, [refresh]);
  return me;
}
