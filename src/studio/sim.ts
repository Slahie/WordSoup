import type { Dictionary } from '../game/dictionary';
import { SelectionInput, type Pt } from '../game/input';
import { hashString } from '../game/rng';
import { GameSession, type RunSummary, type SessionEvent } from '../game/session';
import { READY_SECONDS, RESULTS_DELAY_SECONDS } from '../ui/hudModel';
import { Bot, type BotStats, type InputLike } from './bot/bot';
import type { Lexicon } from './bot/lexicon';
import type { BotConfig } from './bot/profile';

// One Soup Studio round, played headless at full speed. The game is
// deterministic (seeded bowl, fixed 60 Hz physics), so the exact sequence of
// input calls recorded here replays to an identical game when it is rendered
// for the video.

export const FPS = 60;
export const DT = 1 / FPS;
export const READY_FRAMES = Math.round(READY_SECONDS * FPS);
/** Seconds of results card after TIME'S UP + the results delay. */
export const RESULTS_CARD_SECONDS = 4.6;

export interface RoundSpec {
  seed: number;
  bot: BotConfig;
}

/** One SelectionInput call, at a frame, in order. */
export type InputAction =
  | { f: number; k: 'press'; x: number; y: number }
  | { f: number; k: 'move'; x: number; y: number }
  | { f: number; k: 'release' };

export interface WordMoment {
  word: string;
  points: number;
  tier: number;
  comboLevel: number;
  comboUp: boolean;
  fun: boolean;
  beginFrame: number;
  frame: number; // served
  timeLeft: number;
  rapid: number; // valid words in the 6 s up to and including this one
  x: number; // where it was spelled (world coords)
  y: number;
}

export interface AudioCue {
  f: number;
  e: SessionEvent | { type: 'ui'; name: 'ambient' | 'ready' | 'cook' | 'tick' | 'reveal' | 'stop' | 'cleared' };
}

/** An order ticket the customers' bot worked on. */
export interface Ticket {
  word: string;
  frame: number; // when it went up
  served: number; // when its word was served, or -1
}

export interface RoundRecord {
  spec: RoundSpec;
  totalFrames: number;
  startFrame: number; // COOK: the clock starts
  endFrame: number; // TIME'S UP
  cursor: Float32Array; // x, y, down per frame (world coords)
  actions: InputAction[];
  words: WordMoment[];
  rejects: number;
  cues: AudioCue[];
  summary: RunSummary;
  stats: BotStats;
  /** Sentences the Inhuman bot spelled, in order (absent in older recordings). */
  messages?: string[];
  /** Order tickets, in order (only with the 'customer' job). */
  tickets?: Ticket[];
  /** Several rounds laid end to end (joinRounds): every frame above counts from the start of the first. */
  rounds?: RoundRecord[];
  hash: string;
  simMs: number;
}

/** Logs every call the bot makes on the real SelectionInput. */
class RecordingInput implements InputLike {
  frame = 0;
  readonly log: InputAction[] = [];
  constructor(private inner: SelectionInput) {}
  get pressed(): boolean {
    return this.inner.pressed;
  }
  press(p: Pt, touch: boolean, now: number): boolean {
    this.log.push({ f: this.frame, k: 'press', x: p.x, y: p.y });
    return this.inner.press(p, touch, now);
  }
  move(points: Pt[], now: number): void {
    for (const p of points) this.log.push({ f: this.frame, k: 'move', x: p.x, y: p.y });
    this.inner.move(points, now);
  }
  release(): void {
    this.log.push({ f: this.frame, k: 'release' });
    this.inner.release();
  }
}

export function newSession(dict: Dictionary, spec: RoundSpec): GameSession {
  return new GameSession({ mode: 'studio', seed: spec.seed, dict, refill: spec.bot.job !== 'clear' && spec.bot.job !== 'run', orders: spec.bot.job === 'customer', speedrun: spec.bot.job === 'run' });
}

/** The frame each round of a record starts on. */
export function roundStarts(rec: RoundRecord): number[] {
  let at = 0;
  return (rec.rounds ?? [rec]).map((r) => (at += r.totalFrames) - r.totalFrames);
}

/** Lays rounds end to end as one record, so a video can cut between them. Its spec and summary are the last round's. */
export function joinRounds(rounds: RoundRecord[]): RoundRecord {
  const last = rounds[rounds.length - 1];
  const out: RoundRecord = { ...last, rounds, startFrame: rounds[0].startFrame, words: [], cues: [], actions: [], totalFrames: 0, cursor: new Float32Array(rounds.reduce((n, r) => n + r.cursor.length, 0)) };
  for (const r of rounds) {
    const at = out.totalFrames;
    out.cursor.set(r.cursor, at * 3);
    for (const w of r.words) out.words.push({ ...w, beginFrame: w.beginFrame + at, frame: w.frame + at });
    for (const c of r.cues) out.cues.push({ ...c, f: c.f + at });
    for (const a of r.actions) out.actions.push({ ...a, f: a.f + at });
    if (r === last) out.endFrame = r.endFrame < 0 ? -1 : r.endFrame + at;
    out.totalFrames += r.totalFrames;
  }
  return out;
}

export function worldHash(s: GameSession): string {
  return String(hashString(s.world.bodies.map((b) => `${b.id}:${b.ch}:${b.x.toFixed(5)},${b.y.toFixed(5)}`).join('|') + `#${s.score}`));
}

/**
 * Plays a full round with the bot. `yieldEvery` (ms) lets callers keep a page responsive: the returned
 * promise awaits `pause()` whenever that much time has been spent computing.
 */
export async function simulateRound(
  dict: Dictionary, lex: Lexicon, spec: RoundSpec, opts: { pause?: () => Promise<void>; yieldEvery?: number; signal?: AbortSignal } = {},
): Promise<RoundRecord> {
  const t0 = now();
  const session = newSession(dict, spec);
  const input = new SelectionInput(session);
  const rec = new RecordingInput(input);
  const bot = new Bot(session, rec, lex, spec.bot);
  const cues: AudioCue[] = [{ f: 0, e: { type: 'ui', name: 'ambient' } }, { f: 0, e: { type: 'ui', name: 'ready' } }];
  const words: WordMoment[] = [];
  let rejects = 0;
  let frame = 0;
  let beginFrame = 0;
  let endFrame = -1;
  const cursor: number[] = [];
  const served: number[] = []; // frames of valid words
  const tickets: Ticket[] = [];
  let order = '';

  const off = session.on((e) => {
    // An emptied speedrun bowl gets the game's fanfare instead of the time's up sound.
    cues.push({ f: frame, e: session.speedrun && e.type === 'end' && !session.world.bodies.length ? { type: 'ui', name: 'cleared' } : audioEvent(e) });
    if (e.type === 'begin') beginFrame = frame;
    else if (e.type === 'word') {
      served.push(frame);
      const rapid = served.filter((f) => frame - f <= 6 * FPS).length;
      const cx = e.removed.reduce((s, b) => s + b.rx, 0) / e.removed.length;
      const cy = e.removed.reduce((s, b) => s + b.ry, 0) / e.removed.length;
      words.push({
        word: e.found.word, points: e.found.points, tier: e.found.tier, comboLevel: e.comboLevel, comboUp: e.comboUp,
        fun: !!lex.fun[lex.index.get(e.found.word) ?? -1], beginFrame, frame, timeLeft: session.timeLeft, rapid, x: cx, y: cy,
      });
    } else if (e.type === 'double') tickets[tickets.length - 1].served = frame;
    else if (e.type === 'reject') rejects++;
    else if (e.type === 'end') endFrame = frame;
  });

  let lastYield = now();
  const yieldEvery = opts.yieldEvery ?? 12;
  try {
    for (;; frame++) {
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const t = frame * DT;
      if (frame === READY_FRAMES) {
        session.start();
        cues.push({ f: frame, e: { type: 'ui', name: 'cook' } });
      }
      rec.frame = frame;
      bot.step(t);
      input.tick(t * 1000);
      session.update(DT);
      session.syncRenderPose();
      if (session.order !== order) {
        order = session.order;
        if (order) tickets.push({ word: order, frame, served: -1 });
      }
      cursor.push(bot.cursor.x, bot.cursor.y, bot.cursor.down ? 1 : 0);
      if (endFrame >= 0 && frame >= endFrame + Math.round((RESULTS_DELAY_SECONDS + RESULTS_CARD_SECONDS) * FPS)) break;
      if (opts.pause && now() - lastYield > yieldEvery) {
        await opts.pause();
        lastYield = now();
      }
    }
  } finally {
    off();
    bot.dispose();
  }
  // Results card: music and bubbling stop, the score counts up with arcade ticks, then the reveal chime.
  if (endFrame >= 0 && !session.speedrun) {
    const card = endFrame + Math.round(RESULTS_DELAY_SECONDS * FPS);
    cues.push({ f: card, e: { type: 'ui', name: 'stop' } });
    for (let k = 0; k * 0.07 < 1.5; k++) cues.push({ f: card + Math.round(k * 0.07 * FPS), e: { type: 'ui', name: 'tick' } });
    cues.push({ f: card + Math.round(1.5 * FPS), e: { type: 'ui', name: 'reveal' } });
    cues.sort((a, b) => a.f - b.f);
  }
  return {
    spec, totalFrames: frame + 1, startFrame: READY_FRAMES, endFrame, cursor: Float32Array.from(cursor), actions: rec.log, words, rejects, cues,
    summary: session.summary(), stats: bot.stats, messages: [...bot.messages], ...(tickets.length ? { tickets } : {}), hash: worldHash(session), simMs: now() - t0,
  };
}

/**
 * Re-runs a recorded round frame by frame. `onFrame` is called after each physics update with the live
 * session (render from it); return false to stop early.
 */
export function replayRound(dict: Dictionary, record: RoundRecord): Replay {
  return new Replay(dict, record);
}

export class Replay {
  readonly session: GameSession;
  readonly input: SelectionInput;
  frame = -1;
  private ai = 0;

  constructor(dict: Dictionary, readonly record: RoundRecord) {
    this.session = newSession(dict, record.spec);
    this.input = new SelectionInput(this.session);
  }

  get done(): boolean {
    return this.frame >= this.record.totalFrames - 1;
  }

  /** Advance one frame (identical call order to simulateRound). */
  step(): void {
    const f = ++this.frame;
    const t = f * DT;
    const s = this.session;
    if (f === READY_FRAMES) s.start();
    const acts = this.record.actions;
    while (this.ai < acts.length && acts[this.ai].f === f) {
      const a = acts[this.ai++];
      if (a.k === 'press') this.input.press({ x: a.x, y: a.y }, false, t * 1000);
      else if (a.k === 'move') this.input.move([{ x: a.x, y: a.y }], t * 1000);
      else this.input.release();
    }
    this.input.tick(t * 1000);
    s.update(DT);
    s.syncRenderPose();
  }

  cursorAt(f: number): { x: number; y: number; down: boolean } {
    const c = this.record.cursor;
    const i = Math.max(0, Math.min(this.record.totalFrames - 1, f)) * 3;
    return { x: c[i], y: c[i + 1], down: c[i + 2] > 0 };
  }

  /** True when every word served up to frame f matches the recording (for clips that stop early). */
  verifyThrough(f: number): boolean {
    const expect = this.record.words.filter((w) => w.frame <= f).map((w) => w.word).join(',');
    const got = this.session.found.map((w) => w.word).join(',');
    if (expect !== got) return false;
    return f < this.record.totalFrames - 1 || this.verify();
  }

  /** True when the replay reproduced the recorded game exactly. */
  verify(): boolean {
    const a = this.session.found.map((w) => w.word).join(',');
    const b = this.record.summary.words.map((w) => w.word).join(',');
    return a === b && this.session.score === this.record.summary.score && worldHash(this.session) === this.record.hash;
  }
}

/** Strip body references so cues stay small and independent of the live world. */
function audioEvent(e: SessionEvent): SessionEvent {
  switch (e.type) {
    case 'word':
      return { type: 'word', found: { ...e.found }, score: e.score, removed: [], comboLevel: e.comboLevel, comboUp: e.comboUp };
    case 'begin':
    case 'select':
    case 'spawn':
      return { ...e, body: undefined as never } as SessionEvent;
    default:
      return e;
  }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
