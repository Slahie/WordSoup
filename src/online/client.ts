import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { RANKED_VERSION, type ReplayEvent } from '../game/ranked';
import { captchaToken } from './captcha';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLIC_KEY;
export const onlineEnabled = Boolean(url && key);
let client: Promise<SupabaseClient> | undefined;
let guest: Promise<Session> | undefined;

export interface Ticket { id: string; seed: number; day: string; rules: number; player: string }
export interface RankedResult {
  id: string; score: number; rank: number; players: number; newBest: boolean; best: number; climbed: number;
}
export type Period = 'daily' | 'weekly' | 'all' | 'skill';
export interface Board {
  rows: { rank: number; username: string; value: number; division: string | null }[];
  more: boolean;
}
export interface PlayerProfile {
  username: string; registered: boolean; rating: number | null; division: string | null;
  best: number; games: number; words: number; admin: boolean;
  history: { day: string; score: number; summary: { wordCount: number; longest: string; maxCombo: number; goldenFound: boolean } }[];
}
export interface AdminReport {
  dau: number; mau: number; newPlayers: number; returning: number; started: number; completed: number;
  averageDuration: number | null; conversion: number | null; retention: Record<string, number> | null;
  sources: Record<string, number>; scores: Record<string, number>; errors: Record<string, number>;
  flags: { id: string; day: string; username: string; score: number | null; flag: string; status: string }[];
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

function trafficSource() {
  if (!document.referrer) return 'direct';
  const host = new URL(document.referrer).hostname.toLowerCase();
  if (host === location.hostname) return 'direct';
  if (/(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com)$/.test(host)) return 'search';
  if (/(^|\.)(reddit\.com|tiktok\.com|instagram\.com|facebook\.com|x\.com|youtube\.com|t\.co)$/.test(host)) return 'social';
  return 'referral';
}

export async function startRanked(signal: AbortSignal): Promise<Ticket> {
  if (!onlineEnabled || !navigator.onLine) throw new ApiError(503, 'offline', 'Online play is unavailable.');
  // The probe is only needed before creating a new auth identity.
  const existing = await currentSession();
  if (!existing) await api<Board>('leaderboard?period=daily&page=0', { signal });
  signal.throwIfAborted();
  const session = existing ?? await ensureGuest();
  signal.throwIfAborted();
  const ticket = await api<Omit<Ticket, 'player'>>('start', { session, signal, body: { version: RANKED_VERSION, source: trafficSource() } });
  return { ...ticket, player: session.user.id };
}

interface Pending { id: string; player: string; events: ReplayEvent[]; expires: number }
const pendingKey = 'wordsoup:ranked-pending:v1';
let volatile: Pending | undefined;

export function preserveResult(ticket: Ticket, events: ReplayEvent[]): void {
  volatile = { id: ticket.id, player: ticket.player, events, expires: Date.now() + 17 * 60_000 };
  try { localStorage.setItem(pendingKey, JSON.stringify(volatile)); } catch { /* retry in this tab */ }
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
}

export async function sendPending(id?: string): Promise<RankedResult> {
  const pending = readPending(id);
  const session = await currentSession();
  if (!pending || !session || pending.player !== session.user.id) throw new ApiError(409, 'pending', 'No ranked result is pending for this player.');
  try {
    const result = await api<RankedResult>('finish', {
      session, body: { id: pending.id, version: RANKED_VERSION, events: pending.events },
    });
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
export const getProfile = (session: Session, offset: number) => api<PlayerProfile>(`profile?offset=${offset}`, { session });
export const setUsername = (session: Session, name: string) => api<{ username: string }>('username', { session, body: { name } });
export const getAdmin = (session: Session) => api<AdminReport>('admin', { session });
export const moderate = (session: Session, id: string, action: string) => api<{ ok: boolean }>('moderate', { session, body: { id, action } });

export async function reportError(code: 'dictionary' | 'replay_send' | 'ranked_start' | 'game_runtime'): Promise<void> {
  try {
    const session = await currentSession();
    if (session) await api('error', { session, body: { code } });
  } catch { /* gameplay remains available during outages */ }
}
