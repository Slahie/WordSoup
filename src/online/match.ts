import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { RunSummary } from '../game/session';
import { ApiError, authClient, ensureGuest, getProfile, onlineEnabled } from './client';

/**
 * 1v1 matches over Supabase Realtime (broadcast + presence). Both players play the same
 * seeded bowl at the same time and exchange scores. Scores are client-reported, so they only
 * decide the match; each player's points come from the server's own check of their game.
 */

export interface Player { id: string; name: string }
export interface VersusResult { score: number; words: number; longest: string; maxCombo: number; orders: number }
export type MatchEvent =
  | { type: 'opponent'; player: Player | null }
  | { type: 'start'; seed: number; round: number; sig?: string }
  | { type: 'score'; score: number; words: number }
  | { type: 'final'; result: VersusResult }
  | { type: 'rematch' }
  | { type: 'left' }
  | { type: 'closed'; reason: string };

const PREFIX = 'wordsoup-v1';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 5;
/** How long a guest waits to see the host, and a matchmade host waits to see its guest. */
const JOIN_WAIT_MS = 7000;

export function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

export function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}

export const validCode = (code: string) => code.length === CODE_LENGTH && [...code].every((c) => CODE_CHARS.includes(c));

/** Names arrive from other clients: keep them short and plain. */
const cleanName = (raw: unknown) => (typeof raw === 'string' ? raw.replace(/[^A-Za-z0-9_ ]/g, '').trim().slice(0, 20) : '') || 'Player';

export function versusResult(s: RunSummary): VersusResult {
  return { score: s.score, words: s.words.length, longest: s.longest, maxCombo: s.maxCombo, orders: s.orders?.length ?? 0 };
}

function cleanResult(raw: unknown): VersusResult | null {
  const r = raw as Partial<VersusResult> | null;
  if (!r || !Number.isFinite(r.score) || !Number.isFinite(r.words)) return null;
  return {
    score: Math.max(0, Math.floor(r.score!)), words: Math.max(0, Math.floor(r.words!)),
    longest: typeof r.longest === 'string' ? r.longest.replace(/[^a-z]/gi, '').slice(0, 30) : '',
    maxCombo: Number.isFinite(r.maxCombo) ? Math.min(10, Math.max(1, r.maxCombo!)) : 1,
    orders: Number.isFinite(r.orders) ? Math.min(99, Math.max(0, Math.floor(r.orders!))) : 0,
  };
}

let identity: Promise<Player> | undefined;
/** The signed-in (or guest) player, with their public username when one is set. */
export function multiplayerIdentity(): Promise<Player> {
  if (!onlineEnabled) return Promise.reject(new ApiError(503, 'unconfigured', 'Online play is unavailable.'));
  identity ??= (async () => {
    const session = await ensureGuest();
    const id = session.user.id;
    let name = `Guest ${id.replace(/-/g, '').slice(-4).toUpperCase()}`;
    try {
      const profile = await getProfile(session, 0);
      if (!profile.username.startsWith('guest_')) name = profile.username;
    } catch { /* the guest label is fine */ }
    return { id, name };
  })().catch((error) => { identity = undefined; throw error; });
  return identity;
}

function subscribe(channel: RealtimeChannel): Promise<void> {
  return new Promise((resolve, reject) => {
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') resolve();
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(new ApiError(503, 'realtime', 'Could not reach the multiplayer server.'));
    });
  });
}

/** Overridable connection for headless checks; the game uses the signed-in client. */
export interface MatchDeps { client: SupabaseClient; me: Player }
const resolveDeps = async (deps?: MatchDeps): Promise<[SupabaseClient, Player]> =>
  deps ? [deps.client, deps.me] : Promise.all([authClient(), multiplayerIdentity()]);

interface RoomPresence { name: string; role: 'host' | 'guest'; at: number }
interface Message { from: string; to: string; [key: string]: unknown }

export class Match {
  opponent: Player | null = null;
  round = 0;
  private listeners = new Set<(e: MatchEvent) => void>();
  private wantRematch = false;
  private theyWantRematch = false;
  private closed = false;
  private readonly joinedAt = Date.now();
  private everSawOpponent = false;
  private seenOpponent: () => void = () => {};
  private readonly opponentSeen = new Promise<void>((resolve) => { this.seenOpponent = resolve; });
  private starting = false;
  /** Where the host gets each round's bowl: the server signs it so both players can earn points. */
  seedProvider: () => Promise<{ seed: number; sig?: string }> = async () => ({ seed: crypto.getRandomValues(new Uint32Array(1))[0] });
  private joinError: Error | null = null;
  private rejectJoin: ((error: Error) => void) | null = null;

  private constructor(
    private readonly client: SupabaseClient,
    private readonly channel: RealtimeChannel,
    readonly code: string,
    readonly role: 'host' | 'guest',
    readonly me: Player,
    readonly random: boolean,
  ) {}

  /** Opens a lobby. A host resolves immediately; a guest resolves once the host is seen. */
  static async open(code: string, role: 'host' | 'guest', random = false, deps?: MatchDeps): Promise<Match> {
    const [client, me] = await resolveDeps(deps);
    const channel = client.channel(`${PREFIX}-room-${code}`, {
      config: { broadcast: { self: false }, presence: { key: me.id, enabled: true } },
    });
    const match = new Match(client, channel, code, role, me, random);
    channel.on('presence', { event: 'sync' }, () => match.sync());
    channel.on('broadcast', { event: 'msg' }, ({ payload }) => match.receive(payload as Message));
    try {
      await subscribe(channel);
      await channel.track({ name: me.name, role, at: match.joinedAt } satisfies RoomPresence);
    } catch (error) {
      void client.removeChannel(channel);
      throw error;
    }
    if (role === 'guest') await match.waitForOpponent('No open lobby uses that code.');
    return match;
  }

  /** Resolves when an opponent is present; rejects after a short wait or if the lobby is full. */
  waitForOpponent(missing: string, ms = JOIN_WAIT_MS): Promise<void> {
    if (this.joinError) return Promise.reject(this.joinError);
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rejectJoin = null;
        this.leave();
        reject(new ApiError(404, 'missing', missing));
      }, ms);
      this.rejectJoin = (error) => { clearTimeout(timer); reject(error); };
      void this.opponentSeen.then(() => { clearTimeout(timer); this.rejectJoin = null; resolve(); });
    });
  }

  /** Ends the lobby for this client; a pending join rejects, an open one hears 'closed'. */
  private fail(error: Error) {
    this.joinError = error;
    const reject = this.rejectJoin;
    this.rejectJoin = null;
    if (reject) reject(error);
    else this.emit({ type: 'closed', reason: error.message });
    this.leave();
  }

  on(fn: (e: MatchEvent) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private emit(e: MatchEvent) {
    for (const fn of [...this.listeners]) fn(e);
  }

  private sync() {
    if (this.closed) return;
    const state = this.channel.presenceState<RoomPresence>();
    const people = Object.entries(state)
      .map(([id, metas]) => ({ id, ...metas[0] }))
      .filter((p) => p.name !== undefined);
    const hosts = people.filter((p) => p.role === 'host').sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const guests = people.filter((p) => p.role === 'guest').sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    let next: { id: string; name: string } | undefined;
    if (this.role === 'host') {
      next = guests[0];
    } else {
      next = hosts[0];
      // Two guests raced for one lobby: the later one steps aside.
      if (next && guests[0] && guests[0].id !== this.me.id) {
        this.fail(new ApiError(409, 'full', 'That lobby already has two players.'));
        return;
      }
    }
    const before = this.opponent;
    if (next && next.id !== before?.id) {
      this.opponent = { id: next.id, name: cleanName(next.name) };
      this.everSawOpponent = true;
      this.seenOpponent();
      this.emit({ type: 'opponent', player: this.opponent });
    } else if (!next && before) {
      this.opponent = null;
      this.theyWantRematch = false;
      this.emit({ type: 'left' });
      this.emit({ type: 'opponent', player: null });
    }
  }

  private receive(m: Message) {
    if (this.closed || !this.opponent || m.from !== this.opponent.id || m.to !== this.me.id) return;
    switch (m.kind) {
      case 'start': {
        if (this.role !== 'guest' || !Number.isInteger(m.seed) || !Number.isInteger(m.round)) return;
        this.round = m.round as number;
        this.wantRematch = this.theyWantRematch = false;
        const sig = typeof m.sig === 'string' && /^[0-9a-f]{32}$/.test(m.sig) ? m.sig : undefined;
        this.emit({ type: 'start', seed: (m.seed as number) >>> 0, round: this.round, sig });
        return;
      }
      case 'score':
        if (Number.isFinite(m.score) && Number.isFinite(m.words)) {
          this.emit({ type: 'score', score: Math.max(0, Math.floor(m.score as number)), words: Math.max(0, Math.floor(m.words as number)) });
        }
        return;
      case 'final': {
        const result = cleanResult(m.result);
        if (result) this.emit({ type: 'final', result });
        return;
      }
      case 'rematch':
        this.theyWantRematch = true;
        this.emit({ type: 'rematch' });
        if (this.role === 'host' && this.wantRematch) void this.start();
        return;
      case 'bye':
        if (this.opponent) {
          this.opponent = null;
          this.emit({ type: 'left' });
          this.emit({ type: 'opponent', player: null });
        }
        return;
    }
  }

  private send(kind: string, body: Record<string, unknown> = {}) {
    if (this.closed || !this.opponent) return;
    void this.channel.send({ type: 'broadcast', event: 'msg', payload: { kind, from: this.me.id, to: this.opponent.id, ...body } });
  }

  get hadOpponent() { return this.everSawOpponent; }

  /** Host only: begin a round on a fresh shared bowl. */
  async start() {
    if (this.role !== 'host' || !this.opponent || this.closed || this.starting) return;
    this.starting = true;
    try {
      let bowl: { seed: number; sig?: string };
      try { bowl = await this.seedProvider(); } catch { bowl = { seed: crypto.getRandomValues(new Uint32Array(1))[0] }; }
      if (this.closed || !this.opponent) return;
      this.round += 1;
      this.wantRematch = this.theyWantRematch = false;
      this.send('start', { seed: bowl.seed, sig: bowl.sig, round: this.round });
      this.emit({ type: 'start', seed: bowl.seed, round: this.round, sig: bowl.sig });
    } finally { this.starting = false; }
  }

  private lastScore = 0;
  private scoreTimer: ReturnType<typeof setTimeout> | undefined;
  sendScore(score: number, words: number) {
    clearTimeout(this.scoreTimer);
    const wait = Math.max(0, 250 - (Date.now() - this.lastScore));
    this.scoreTimer = setTimeout(() => {
      this.lastScore = Date.now();
      this.send('score', { score, words });
    }, wait);
  }

  sendFinal(result: VersusResult) {
    clearTimeout(this.scoreTimer);
    this.send('final', { result });
  }

  requestRematch() {
    this.wantRematch = true;
    this.send('rematch');
    if (this.role === 'host' && this.theyWantRematch) void this.start();
  }

  leave() {
    if (this.closed) return;
    this.send('bye');
    this.closed = true;
    this.listeners.clear();
    clearTimeout(this.scoreTimer);
    void this.channel.untrack().catch(() => {}).finally(() => { void this.client.removeChannel(this.channel); });
  }
}

interface QueuePresence { name: string; at: number }

/**
 * Random matchmaking. Everyone waiting tracks presence in one queue channel. Sorted by arrival,
 * players pair off (0,1), (2,3)…; the first of each pair invites the second to a fresh lobby.
 * If the invitee never arrives, the host returns to the queue.
 */
export async function findRandomMatch(signal: AbortSignal, deps?: MatchDeps): Promise<Match> {
  const [client, me] = await resolveDeps(deps);
  const at = Date.now();
  while (!signal.aborted) {
    const offer = await waitForPairing(client, me, at, signal);
    if (signal.aborted) break;
    try {
      const match = await Match.open(offer.code, offer.role, true, { client, me });
      if (offer.role === 'host') await match.waitForOpponent('Opponent did not arrive.');
      if (signal.aborted) { match.leave(); break; }
      return match;
    } catch (error) {
      if (!(error instanceof ApiError) || !['missing', 'full'].includes(error.code)) throw error;
      // Pairing fell through: queue again, keeping our place in line.
    }
  }
  throw new DOMException('Matchmaking cancelled', 'AbortError');
}

function waitForPairing(
  client: SupabaseClient, me: Player, at: number, signal: AbortSignal,
): Promise<{ code: string; role: 'host' | 'guest' }> {
  return new Promise((resolve, reject) => {
    const channel = client.channel(`${PREFIX}-queue`, {
      config: { broadcast: { self: false }, presence: { key: me.id, enabled: true } },
    });
    let done = false;
    let inviting = false;
    const finish = (value?: { code: string; role: 'host' | 'guest' }, error?: unknown) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      void channel.untrack().catch(() => {}).finally(() => { void client.removeChannel(channel); });
      if (value) resolve(value);
      else reject(error);
    };
    const abort = () => finish(undefined, new DOMException('Matchmaking cancelled', 'AbortError'));
    signal.addEventListener('abort', abort);

    channel.on('broadcast', { event: 'invite' }, ({ payload }) => {
      const m = payload as { to?: string; code?: string };
      if (!inviting && m.to === me.id && typeof m.code === 'string' && validCode(m.code)) finish({ code: m.code, role: 'guest' });
    });
    channel.on('presence', { event: 'sync' }, () => {
      if (done || inviting) return;
      const line = Object.entries(channel.presenceState<QueuePresence>())
        .map(([id, metas]) => ({ id, at: metas[0]?.at ?? 0 }))
        .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
      const i = line.findIndex((p) => p.id === me.id);
      if (i < 0 || i % 2 === 1 || !line[i + 1]) return;
      const code = newCode();
      inviting = true;
      // Leave the queue only after the invite is out, or the channel teardown can drop it.
      void channel.send({ type: 'broadcast', event: 'invite', payload: { from: me.id, to: line[i + 1].id, code } })
        .catch(() => {})
        .finally(() => finish({ code, role: 'host' }));
    });
    subscribe(channel)
      .then(() => channel.track({ name: me.name, at } satisfies QueuePresence))
      .catch((error) => finish(undefined, error));
  });
}
