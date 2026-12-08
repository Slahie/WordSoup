import type { Dictionary } from '../../game/dictionary';
import type { Farm } from '../farm';
import { getLexicon, studioSeed } from '../farm';
import { newId } from '../gallery/db';
import type { Personality, Skill } from '../bot/profile';
import { breathe } from '../record/render';
import { bitrateFor, dprFor, getStudio } from '../settings';
import type { RoundRecord } from '../sim';
import { KIND_INFO, kindLabel, type ShortKind } from './kinds';
import { ATTEMPTS, LONG_CHANCE, botFor, cutIsGreat, cutScore, longTarget, planShort, type ShortCut } from './plan';
import { applyEdit, newEdit, type EditedCut } from './edit';
import { playFor } from './play';
import { renderShort } from './render';
import {
  dayKey, drawKind, dueSlot, loadSchedule, markSlot, rememberTitle, saveSchedule, toggleKind, type ScheduleState, type SlotTime,
} from './schedule';
import { nextNumber, saveSession, swapEdit, type SessionItem } from './store';
import { pickTitle } from './titles';

// Recording sessions. A session plays one bowl and saves one short vertical video, of a type drawn from the ones
// you picked, titled from that type's list. With auto-record on, sessions start at the scheduled times while the Studio is
// open (the computer must be awake). A running Farm is paused for the session and resumed afterwards.

export type RunStatus = 'idle' | 'running' | 'error';

export interface SessionSnapshot {
  status: RunStatus;
  phase: string;
  progress: number;
  /** What's being made right now (the type is only known once the session starts). */
  current: { kind: ShortKind; long: boolean; number: number; slot: SlotTime | null } | null;
  schedule: ScheduleState;
  log: string[];
  lastId: string | null;
}

const TICK_MS = 15_000;

export class SessionRunner {
  readonly canvas: HTMLCanvasElement;
  private snap: SessionSnapshot;
  private listeners = new Set<() => void>();
  private abort: AbortController | null = null;
  private timer: number | null = null;
  private wake: WakeLockSentinel | null = null;

  constructor(private dict: Dictionary, private farm: Farm | null) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1080;
    this.canvas.height = 1920;
    this.canvas.className = 'studio-canvas pixel';
    this.canvas.setAttribute('aria-label', 'Session video preview');
    this.snap = { status: 'idle', phase: 'Ready', progress: 0, current: null, schedule: loadSchedule(), log: [], lastId: null };
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  get = () => this.snap;
  private set(patch: Partial<SessionSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((fn) => fn());
  }
  private setSchedule(s: ScheduleState): void {
    saveSchedule(s);
    this.set({ schedule: s });
  }
  private log(line: string): void {
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    this.set({ log: [`${stamp}  ${line}`, ...this.snap.log].slice(0, 60), phase: line });
  }

  get running(): boolean {
    return this.snap.status === 'running';
  }

  // ---------- Schedule ----------

  /** Starts watching the clock (while the Studio is open). */
  startScheduler(): void {
    if (this.timer !== null) return;
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
    document.addEventListener('visibilitychange', this.onVisible);
    void this.keepAwake();
    this.tick();
  }

  stopScheduler(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    document.removeEventListener('visibilitychange', this.onVisible);
    void this.release();
  }

  setAuto(on: boolean): void {
    this.setSchedule({ ...this.snap.schedule, auto: on });
    this.log(on ? 'Auto-record on: sessions start at the scheduled times while this Studio stays open' : 'Auto-record off');
    void (on ? this.keepAwake() : this.release());
    if (on) this.tick();
  }

  /** Picks or drops a video type for the next sessions. */
  toggleKind(kind: ShortKind): void {
    this.setSchedule(toggleKind(this.snap.schedule, kind));
  }

  private tick = (): void => {
    if (!this.snap.schedule.auto || this.running) return;
    const slot = dueSlot(this.snap.schedule, Date.now());
    if (slot) void this.record(slot);
  };

  private onVisible = () => {
    if (!document.hidden) {
      void this.keepAwake();
      this.tick();
    }
  };

  /** Keeps the screen (and so the computer) awake while auto-record is on and the Studio is visible. */
  private async keepAwake(): Promise<void> {
    if (!this.snap.schedule.auto || this.wake || document.hidden || !('wakeLock' in navigator)) return;
    try {
      this.wake = await navigator.wakeLock.request('screen');
      this.wake.addEventListener('release', () => (this.wake = null));
    } catch {
      /* not allowed right now: the schedule still runs while the computer is awake */
    }
  }

  private async release(): Promise<void> {
    const w = this.wake;
    this.wake = null;
    await w?.release().catch(() => {});
  }

  // ---------- Recording ----------

  stop(): void {
    if (!this.running) return;
    this.log('Stopping…');
    this.abort?.abort();
  }

  /** Records one session now (`slot` when it is a scheduled one). `only` and `long` skip the draws (for tests). */
  async record(slot: SlotTime | null = null, only?: ShortKind, long?: boolean): Promise<void> {
    if (this.running) return;
    const abort = (this.abort = new AbortController());
    const signal = abort.signal;
    const startedAt = Date.now();
    const day = dayKey(new Date(startedAt));
    const drawn = only ? { kind: only, state: this.snap.schedule } : drawKind(this.snap.schedule, day, Math.random);
    let sched = drawn.state;
    if (slot) sched = markSlot(sched, day, slot, { status: 'running', at: startedAt });
    this.setSchedule(sched);
    // Now and then a long cut (30–60 s) instead of the type's usual length.
    const wantLong = long ?? Math.random() < LONG_CHANCE;
    const number = await nextNumber(day);
    this.set({ status: 'running', progress: 0, current: { kind: drawn.kind, long: wantLong, number, slot } });
    this.log(`Session ${number}${slot ? ` (${slot})` : ''}: ${kindLabel(drawn.kind)}${wantLong ? ', long cut' : ''}`);
    const pausedFarm = this.farm?.get().status === 'running';
    if (pausedFarm) {
      this.farm!.pause();
      this.log('Farm paused for the session');
    }
    try {
      const made = await this.make(drawn.kind, wantLong, signal);
      const item = await this.save(made, day, number, slot, startedAt);
      if (slot) this.setSchedule(markSlot(this.snap.schedule, day, slot, { status: 'done', at: Date.now(), sessionId: item.id }));
      this.set({ status: 'idle', progress: 0, current: null, lastId: item.id });
      this.log(`Saved session ${number}: “${item.title}” (${item.duration.toFixed(1)} s, ${(item.size / 1048576).toFixed(1)} MB)`);
    } catch (e) {
      const stopped = (e as { name?: string })?.name === 'AbortError';
      if (slot) this.setSchedule(markSlot(this.snap.schedule, day, slot, { status: 'failed', at: Date.now() }));
      this.set({ status: stopped ? 'idle' : 'error', progress: 0, current: null });
      this.log(stopped ? `Session ${number} stopped` : `Session ${number} failed: ${(e as Error).message ?? e}`);
    } finally {
      if (pausedFarm) this.farm!.resume();
      if (this.abort === abort) this.abort = null;
    }
  }

  /** Edits a saved session again: the same round and moments, cut a different way. The current video is kept as its last edit. */
  async redo(item: SessionItem): Promise<void> {
    if (this.running) return;
    const abort = (this.abort = new AbortController());
    this.set({ status: 'running', progress: 0, current: { kind: item.kind, long: !!item.long, number: item.number, slot: null } });
    this.log(`Session ${item.number}: redoing the edits`);
    const pausedFarm = this.farm?.get().status === 'running';
    if (pausedFarm) this.farm!.pause();
    try {
      const { rec, cut } = await this.replay(item, abort.signal);
      const edited = applyEdit(cut, rec, newEdit(item.edit));
      const { blob, thumb, duration, width, height, fps, mime, ext, codec } = await this.render(rec, edited, abort.signal);
      await swapEdit(item.id, { blob, version: { thumb, duration, width, height, fps, mime, ext, codec, size: blob.size, edit: editId(edited) } });
      this.set({ status: 'idle', progress: 0, current: null, lastId: item.id });
      this.log(`Session ${item.number} has a new ${edited.edit.style} edit (${duration.toFixed(1)} s)`);
    } catch (e) {
      const stopped = (e as { name?: string })?.name === 'AbortError';
      this.set({ status: stopped ? 'idle' : 'error', progress: 0, current: null });
      this.log(stopped ? `Session ${item.number}: redo stopped, video unchanged` : `Session ${item.number}: ${(e as Error).message ?? e}`);
    } finally {
      if (pausedFarm) this.farm!.resume();
      if (this.abort === abort) this.abort = null;
    }
  }

  /** Plays a saved session's round again (same seeds, same bot, so the same game) and finds its moments. */
  private async replay(item: SessionItem, signal: AbortSignal): Promise<{ rec: RoundRecord; cut: ShortCut }> {
    const bot = { ...botFor(item.kind, Math.random), personality: item.personality as Personality, skill: item.skill as Skill, seed: item.botSeed };
    const rec = await playFor(item.kind, this.dict, getLexicon(this.dict), { seed: item.seed, bot }, { signal, pause: breathe, yieldEvery: 12 });
    // Sessions from before edits must still give the same video. Their long cuts didn't keep the length they aimed for: the closest is it.
    const targets = !item.long || item.target ? [item.target] : Array.from({ length: 25 }, (_, i) => 34 + i);
    const length = item.full?.duration ?? item.duration;
    const cuts = targets.map((target) => planShort(item.kind, rec, { long: item.long, target })).filter((c) => c && (item.edit || item.last || c.summary === item.summary)) as ShortCut[];
    if (rec.summary.score !== item.score || !cuts.length) throw new Error('recorded with an older version of the game, so it can’t be edited again');
    return { rec, cut: cuts.reduce((a, b) => (Math.abs(b.duration - length) < Math.abs(a.duration - length) ? b : a)) };
  }

  private render(rec: RoundRecord, cut: EditedCut, signal: AbortSignal): ReturnType<typeof renderShort> {
    const s = getStudio();
    const vertical = { ...s, frame: 'vertical' as const };
    return renderShort(this.dict, rec, cut, { dpr: dprFor(vertical), frame: 'vertical', fps: s.fps, bitrate: bitrateFor(vertical), container: 'mp4', mix: s.mix }, {
      canvas: this.canvas, signal, onProgress: (p) => this.set({ progress: p }),
    });
  }

  /** Plays bowls until one has a good moment for this type, then cuts, edits and renders it. */
  private async make(kind: ShortKind, long: boolean, signal: AbortSignal): Promise<{ kind: ShortKind; rec: RoundRecord; cut: EditedCut; target: number; res: Awaited<ReturnType<typeof renderShort>> }> {
    const lex = getLexicon(this.dict);
    let found = await this.find(kind, lex, signal, long);
    if (!found && long) {
      this.log(`No long ${KIND_INFO[kind].name.toLowerCase()} cut in ${ATTEMPTS[kind]} bowls: making the usual length`);
      this.set({ current: this.snap.current && { ...this.snap.current, long: false } });
      found = await this.find(kind, lex, signal);
    }
    // Very rare (no bowl offered the moment): keep looking if it's a speedrun-free session, since a speedrun is always possible.
    const only = !this.snap.schedule.kinds.includes('speedrun');
    for (let i = 0; !found && only && i < 3; i++) found = await this.find(kind, lex, signal);
    if (!found && only) throw new Error(`no ${KIND_INFO[kind].name.toLowerCase()} moment turned up. Try again`);
    if (!found) {
      this.log(`No ${KIND_INFO[kind].name.toLowerCase()} moment in ${ATTEMPTS[kind]} bowls: making a speedrun instead`);
      kind = 'speedrun';
      this.set({ current: this.snap.current && { ...this.snap.current, kind } });
      found = await this.find(kind, lex, signal);
      if (!found) throw new Error('No usable bowl');
    }
    const { rec, target } = found;
    const cut = applyEdit(found.cut, rec, newEdit());
    this.log(`Recording ${cut.long ? 'long ' : ''}${KIND_INFO[kind].name.toLowerCase()} (${cut.duration.toFixed(1)} s, ${kind === 'run' ? 'uncut' : `${cut.edit.style} edit`}): ${cut.summary}`);
    return { kind, rec, cut, target, res: await this.render(rec, cut, signal) };
  }

  private async find(kind: ShortKind, lex: ReturnType<typeof getLexicon>, signal: AbortSignal, long = false): Promise<{ rec: RoundRecord; cut: ShortCut; target: number } | null> {
    let best: { rec: RoundRecord; cut: ShortCut; target: number } | null = null;
    const target = longTarget(Math.random);
    for (let i = 0; i < ATTEMPTS[kind]; i++) {
      this.set({ phase: `Playing bowl ${i + 1} for a ${long ? 'long ' : ''}${KIND_INFO[kind].name.toLowerCase()} moment`, progress: 0 });
      const spec = { seed: studioSeed(), bot: { ...botFor(kind, Math.random, long), seed: crypto.getRandomValues(new Uint32Array(1))[0] } };
      const rec = await playFor(kind, this.dict, lex, spec, { signal, pause: breathe, yieldEvery: 12 });
      const cut = planShort(kind, rec, { long, target });
      if (cut && (!best || cutScore(cut) > cutScore(best.cut))) best = { rec, cut, target };
      if (best && cutIsGreat(best.cut)) break;
    }
    return best;
  }

  private async save(m: Awaited<ReturnType<SessionRunner['make']>>, day: string, number: number, slot: SlotTime | null, startedAt: number): Promise<SessionItem> {
    const title = pickTitle(m.kind, this.snap.schedule.recentTitles);
    const r = m.res;
    const item: SessionItem = {
      id: newId(), day, number, startedAt, createdAt: Date.now(), slot, kind: m.kind, long: m.cut.long, target: m.cut.long ? m.target : undefined, edit: editId(m.cut), title, summary: m.cut.summary,
      duration: r.duration, width: r.width, height: r.height, fps: r.fps, mime: r.mime, ext: r.ext, size: r.blob.size, codec: r.codec,
      seed: m.rec.spec.seed, botSeed: m.rec.spec.bot.seed, personality: m.rec.spec.bot.personality, skill: m.rec.spec.bot.skill,
      score: m.rec.summary.score, downloaded: false, thumb: r.thumb,
    };
    await saveSession(item, r.blob);
    this.setSchedule(rememberTitle(this.snap.schedule, title));
    return item;
  }

  /** Another title for a saved session (never the same one again right away). */
  shuffleTitle(kind: ShortKind, current: string): string {
    const title = pickTitle(kind, this.snap.schedule.recentTitles, current);
    this.setSchedule(rememberTitle(this.snap.schedule, title));
    return title;
  }
}

const editId = ({ edit }: EditedCut) => ({ seed: edit.seed, style: edit.style });

let singleton: SessionRunner | null = null;
export function sessionRunner(dict: Dictionary, farm: Farm | null): SessionRunner {
  if (!singleton) singleton = new SessionRunner(dict, farm);
  return singleton;
}
