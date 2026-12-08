import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { RANKED_VERSION, type ReplayEvent } from '../game/ranked';
import { cleanUpgrades, type UpgradeId, type Upgrades } from '../game/upgrades';
import { captchaToken } from './captcha';

export { CaptchaCancelled } from './captcha';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLIC_KEY;
export const onlineEnabled = Boolean(url && key);
let client: Promise<SupabaseClient> | undefined;
let guest: Promise<Session> | undefined;

/** Solo bowls for points, 1v1 bowls, and races to an empty bowl. */
export type Kind = 'ranked' | 'versus' | 'speedrun';
/** A player's croutons and kitchen upgrade levels. */
export interface KitchenState { croutons: number; earned: number; levels: Upgrades }
/** A bowl issued by the server. Without an id (a 1v1 bowl already played) it can't be counted again. */
export interface BowlTicket {
  id: string | null; seed: number; sig?: string; kind: Kind; player: string;
  /** Kitchen upgrade levels the server will replay this bowl with. */
  upgrades: Upgrades;
}
/** What a verified bowl earned, and the totals it brought the player to. */
export interface BowlResult {
  id: string; kind: Kind; score: number; points: number; multiplier: number; streak: number;
  today: number; todayGames: number; lifetime: number; croutons: number; balance: number;
  /** Best single score, or the fastest time in ms for a speedrun. */
  best: number; newBest: boolean; time?: number;
}
/** Point totals for the day and for life, then the fastest speedruns of the day and of all time (values in ms). */
export type Period = 'daily' | 'points' | 'speed' | 'speed-all';
/** `value` is what the board is sorted by. The rest is missing from a board cached by the previous release. */
export interface BoardRow {
  rank: number; username: string; value: number;
  /** Fastest run in ms, or highest single game. */
  best?: number;
  /** Fastest run or points today: null without one. */
  today?: number | null;
  /** Finished games of this mode. */
  games?: number;
  /** Ranked: lifetime points. */
  total?: number;
  /** Speedrun: the day of the fastest run, and the words it took. */
  day?: string; words?: number;
}
export interface Board {
  rows: BoardRow[];
  more: boolean;
  /** The world record, or the highest single ranked game. */
  record?: { username: string; value: number; day?: string } | null;
  /** Everyone who has finished a game of this mode, and how many they finished. */
  players?: number; games?: number;
}
export interface PlayerProfile {
  username: string; registered: boolean; admin: boolean;
  points?: number; today?: number; best: number; bestTime?: number | null; games: number; words: number;
  streak?: number; multiplier?: number;
  kitchen?: KitchenState;
  history: { day: string; points: number; games: number }[];
}
/** How a player left a ranked bowl before it ended. */
export type LeaveReason = 'quit' | 'hidden' | 'closed';
export interface AdminReport {
  dau: number; mau: number; totalBowls?: number; newPlayers: number; returning: number; started: number; completed: number;
  speedStarted?: number; speedCompleted?: number;
  averageDuration: number | null; conversion: number | null; retention: Record<string, number> | null;
  sources: Record<string, number>; scores: Record<string, number>; errors: Record<string, number>;
  unfinished?: { reason: LeaveReason | 'paused' | 'check' | 'unknown'; from: number | null; total: number }[];
  flags: { id: string; day: string; username: string; score: number | null; time?: number | null; flag: string; status: string }[];
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export function authClient(): Promise<SupabaseClient> {
  if (!onlineEnabled) return Promise.reject(new ApiError(503, 'unconfigured', 'Online play is unavailable.'));
  client ??= import('@supabase/supabase-js').then(({ createClient }) => createClient(url, key, {
    auth: { flowType: 'pkce', storageKey: 'wordsoup:auth' },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(8000) }) },
  }));
  return client;
}

export async function currentSession(): Promise<Session | null> {
  if (!onlineEnabled) return null;
  const { data } = await (await authClient()).auth.getSession();
  return data.session;
}

export async function googleSignInAvailable(): Promise<boolean> {
  const response = await fetch(`${url.replace(/\/$/, '')}/auth/v1/settings`, {
    headers: { apikey: key }, signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return false;
  const settings = await response.json();
  return settings.external?.google === true;
}

export async function ensureGuest(): Promise<Session> {
  guest ??= (async () => {
    const existing = await currentSession();
    if (existing) return existing;
    if (!navigator.onLine) throw new ApiError(503, 'offline', 'You’re offline.');
    const { data, error } = await (await authClient()).auth.signInAnonymously({ options: { captchaToken: await captchaToken() } });
    if (error || !data.session) throw new ApiError(503, 'auth', 'Could not start an online guest session.');
    return data.session;
  })().finally(() => { guest = undefined; });
  return guest;
}

async function api<T>(route: string, options: { session?: Session; body?: object; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.session) headers.Authorization = `Bearer ${options.session.access_token}`;
  if (options.body) headers['Content-Type'] = 'application/json';
  const timeout = AbortSignal.timeout(options.body && route === 'finish' ? 24_000 : 8500);
  const response = await fetch(`/api/${route}`, {
    method: options.body ? 'POST' : 'GET', headers, body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new ApiError(503, 'unavailable', 'Online play is unavailable.');
  }
  const data = await response.json();
  if (!response.ok) throw new ApiError(response.status, data.code, data.error);
  return data as T;
}

export const canPublishRun = (file: File) =>
  onlineEnabled && file.size <= 6 * 1024 * 1024 && ['video/mp4', 'video/webm'].includes(file.type);

export async function publishRunVideo(id: string, file: File): Promise<string> {
  const session = await ensureGuest();
  const reservation = await api<{ published: boolean }>('share-run', { session, body: { action: 'reserve', id, mime: file.type } });
  if (!reservation.published) {
    // Standard upload goes straight to the private bucket. The API only handles small JSON requests.
    const upload = await fetch(`${url.replace(/\/$/, '')}/storage/v1/object/run-clips/${id}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${session.access_token}`, 'Content-Type': file.type },
      body: file, signal: AbortSignal.timeout(120_000),
    });
    if (!upload.ok) {
      // A retry can find an existing object if the first upload completed after a lost response.
      const failure = await upload.json().catch(() => ({})) as { error?: string; statusCode?: string };
      if (failure.error !== 'Duplicate' && failure.statusCode !== '409' && upload.status !== 409) {
        throw new ApiError(upload.status, 'clip_upload', 'The upload failed. Try again or save the video.');
      }
    }
  }
  const result = await api<{ path: string }>('share-run', { session, body: { action: 'publish', id } });
  return new URL(result.path, location.origin).href;
}

/** Set once an administrator's profile loads here, so guest play in the owner's browsers stays out of the stats. */
const internalKey = 'wordsoup:internal';

function trafficSource() {
  try { if (localStorage.getItem(internalKey)) return 'internal'; } catch { /* storage is blocked */ }
  if (!document.referrer) return 'direct';
  const host = new URL(document.referrer).hostname.toLowerCase();
  if (host === location.hostname) return 'direct';
  if (/(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com)$/.test(host)) return 'search';
  if (/(^|\.)(reddit\.com|tiktok\.com|instagram\.com|facebook\.com|x\.com|youtube\.com|t\.co)$/.test(host)) return 'social';
  return 'referral';
}

let playToken = '';

/** Asks for a fresh bowl. A 1v1 guest passes the host's signed seed. */
export async function startBowl(kind: Kind, signal?: AbortSignal, shared?: { seed: number; sig: string }): Promise<BowlTicket> {
  if (!onlineEnabled || !navigator.onLine) throw new ApiError(503, 'offline', 'Online play is unavailable.');
  const existing = await currentSession();
  // Before creating a new auth identity, make sure the game server answers.
  if (!existing) await api<Board>('leaderboard?period=daily&page=0', { signal });
  signal?.throwIfAborted();
  const session = existing ?? await ensureGuest();
  signal?.throwIfAborted();
  const ticket = await api<Omit<BowlTicket, 'player'>>('play', {
    session, signal, body: { version: RANKED_VERSION, kind, source: trafficSource(), ...shared },
  });
  playToken = session.access_token;
  return { ...ticket, upgrades: cleanUpgrades(ticket.upgrades), player: session.user.id };
}

/** Notes where a player left a ranked bowl. Sent at once with the start's token: a closing page can't wait for a session lookup. */
export function reportLeft(ticket: BowlTicket, reason: LeaveReason, second: number): void {
  void fetch('/api/left', {
    method: 'POST', keepalive: true, headers: { Authorization: `Bearer ${playToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ticket.id, reason, second }),
  }).catch(() => { /* statistics only */ });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends a finished bowl's replay and rides out a busy or briefly overloaded verifier. A check the server
 * dropped part-way keeps its claim for 15 seconds, so transient failures wait past that before retrying,
 * with jitter so that players who finished together don't all retry together. Gives up after ~100 s and
 * throws the last error; the caller's "Try again" stays available.
 */
async function submitReplay(session: Session, pending: Pending): Promise<BowlResult> {
  const body = { id: pending.id, version: RANKED_VERSION, events: pending.events };
  // Everyone who pressed Play in the same second finishes in the same second. Spread those sends.
  if (pending.kind !== 'speedrun') await sleep(Math.random() * 2000);
  const deadline = Date.now() + 100_000;
  for (let attempt = 0; ; attempt++) {
    try {
      return await api<BowlResult>('finish', { session, body });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      const transient = !(error instanceof ApiError) || error.status >= 500 || error.status === 429;
      let wait: number;
      if (code === 'early') wait = 2500;
      else if (code === 'busy') wait = 4000 + Math.random() * 3000;
      else if (transient && navigator.onLine && code !== 'offline' && code !== 'unconfigured') wait = 16_000 + Math.random() * 8000;
      else throw error;
      if (attempt >= 6 || Date.now() + wait > deadline) throw error;
      await sleep(wait);
    }
  }
}

interface Pending { id: string; kind: Kind; player: string; events: ReplayEvent[]; expires: number }
const pendingKey = 'wordsoup:pending:v2';
let volatile: Pending | undefined;

/** Keeps a finished bowl until the server has counted it, through a dropped connection or a reload. */
export function preserveResult(ticket: BowlTicket, events: ReplayEvent[]): void {
  if (!ticket.id) return;
  volatile = { id: ticket.id, kind: ticket.kind, player: ticket.player, events, expires: Date.now() + 17 * 60_000 };
  try { localStorage.setItem(pendingKey, JSON.stringify(volatile)); } catch { /* retry in this tab */ }
  pendingListeners.forEach((listener) => listener());
}

const pendingListeners = new Set<() => void>();
/** Notifies when a pending result is saved or settled, so "Retry last game" never goes stale. */
export function onPendingChange(listener: () => void): () => void {
  pendingListeners.add(listener);
  return () => { pendingListeners.delete(listener); };
}

function readPending(id?: string): Pending | undefined {
  let pending = volatile;
  if (!pending) {
    try { pending = JSON.parse(localStorage.getItem(pendingKey) ?? 'null') ?? undefined; } catch { /* invalid local item */ }
  }
  if (pending && pending.expires <= Date.now()) {
    clearPending(pending.id);
    return undefined;
  }
  return pending && (!id || id === pending.id) ? pending : undefined;
}

export function hasPendingResult(): boolean {
  return Boolean(readPending());
}

function clearPending(id: string) {
  if (volatile?.id === id) volatile = undefined;
  try {
    const saved = JSON.parse(localStorage.getItem(pendingKey) ?? 'null');
    if (saved?.id === id) localStorage.removeItem(pendingKey);
  } catch { /* unavailable storage */ }
  pendingListeners.forEach((listener) => listener());
}

export async function sendPending(id?: string): Promise<BowlResult> {
  const pending = readPending(id);
  const session = await currentSession();
  if (!pending || !session || pending.player !== session.user.id) throw new ApiError(409, 'pending', 'Sign in again to count this game.');
  try {
    const result = await submitReplay(session, pending);
    clearPending(pending.id);
    return result;
  } catch (error) {
    if (error instanceof ApiError && ['replay', 'closed', 'ticket'].includes(error.code)) clearPending(pending.id);
    if (error instanceof ApiError && error.status < 500) throw error;
    void reportError('replay_send');
    throw error;
  }
}

export const getBoard = (period: Period, page: number) => api<Board>(`leaderboard?period=${period}&page=${page}`);
export interface Around {
  place: number; players: number; value: number;
  rows: { rank: number; pos: number; username: string; value: number; me: boolean }[];
}
export const getAround = (session: Session, period: Period) => api<Around | null>(`around?period=${period}`, { session });
export async function getProfile(session: Session, offset: number): Promise<PlayerProfile> {
  const profile = await api<PlayerProfile>(`profile?offset=${offset}`, { session });
  if (profile.admin) try { localStorage.setItem(internalKey, '1'); } catch { /* storage is blocked */ }
  return profile;
}
export const setUsername = (session: Session, name: string) => api<{ username: string }>('username', { session, body: { name } });
/** Buys the next level of an upgrade with croutons. */
export async function buyUpgrade(upgrade: UpgradeId): Promise<KitchenState> {
  const session = await currentSession();
  if (!session) throw new ApiError(409, 'buy', 'Play a game to earn your first croutons.');
  const kitchen = await api<KitchenState>('buy', { session, body: { upgrade } });
  return { ...kitchen, levels: cleanUpgrades(kitchen.levels) };
}
export const getAdmin = (session: Session) => api<AdminReport>('admin', { session });
export const moderate = (session: Session, id: string, action: string) => api<{ ok: boolean }>('moderate', { session, body: { id, action } });

export async function reportError(code: 'dictionary' | 'replay_send' | 'ranked_start' | 'game_runtime'): Promise<void> {
  try {
    const session = await currentSession();
    if (session) await api('error', { session, body: { code } });
  } catch { /* gameplay remains available during outages */ }
}
