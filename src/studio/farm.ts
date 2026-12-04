import { dailySeed, easternDateKey, previousDateKey } from '../game/daily';
import type { Dictionary } from '../game/dictionary';
import { comboMultiplier } from '../game/rules';
import { Lexicon } from './bot/lexicon';
import { PERSONALITIES, SKILLS, type Personality, type Skill } from './bot/profile';
import { captionsForClip, captionsForRound } from './captions';
import { enforceLimits, listItems, newId, requestPersistence, saveItem, storageUsage, type GalleryItem } from './gallery/db';
import { detectMoments, planClips, roundQuality, type ClipPlan, type Moment } from './highlights';
import { breathe, previewRound, renderClip, type RenderControl, type RenderResult } from './record/render';
import { bitrateFor, dprFor, getStudio, type StudioSettings } from './settings';
import { simulateRound, type RoundRecord } from './sim';

// Continuous farming: new bowl → pick a strategy → play it headless at full
// speed → keep it only if it has a moment worth posting → render the full
// round and/or highlight clips → save to the gallery → repeat. With live view
// on (and the Farm tab visible), every round is also played on the stage at
// normal speed with sound; a kept round is recorded during that same pass. Bounded by the
// session duration, the storage budget and the clip cap; survives background
// tabs (message-channel scheduling, recording clock) and recording failures.

export type FarmStatus = 'idle' | 'running' | 'paused' | 'stopping' | 'error';

/** What the stage shows: nothing yet, a bowl simulated off-screen, a round played but not kept, a recording. */
export type StageView = 'idle' | 'sim' | 'watch' | 'round' | 'clip';

export interface FarmSnapshot {
  status: FarmStatus;
  phase: string;
  progress: number; // 0..1 of the current render
  rounds: number;
  skipped: number;
  rendered: number;
  saved: number;
  failures: number;
  startedAt: number | null;
  bestQuality: number;
  last: { personality: string; score: number; quality: number; words: number; best: string } | null;
  storageMB: number;
  message: string;
  log: string[];
  view: StageView;
  viewNote: string;
}

const INITIAL: FarmSnapshot = {
  status: 'idle', phase: 'Ready', progress: 0, rounds: 0, skipped: 0, rendered: 0, saved: 0, failures: 0, startedAt: null, bestQuality: 0,
  last: null, storageMB: 0, message: '', log: [], view: 'idle', viewNote: '',
};

let lexicon: { dict: Dictionary; lex: Lexicon } | null = null;
export function getLexicon(dict: Dictionary): Lexicon {
  if (lexicon?.dict !== dict) lexicon = { dict, lex: new Lexicon(dict) };
  return lexicon.lex;
}

/** A bowl seed that can never be a Daily Bowl (footage must not spoil a daily puzzle or its Golden Word). */
export function studioSeed(): number {
  const daily = new Set<number>();
  let key = easternDateKey(new Date(Date.now() + 400 * 86400000));
  for (let i = 0; i < 800; i++) {
    daily.add(dailySeed(key));
    key = previousDateKey(key);
  }
  for (;;) {
    const s = crypto.getRandomValues(new Uint32Array(1))[0];
    if (!daily.has(s)) return s;
  }
}

const ROTATION: Personality[] = ['viral', 'viral', 'longest', 'viral', 'rarest', 'score', 'viral', 'multiplier', 'clutch', 'viral', 'speed', 'normal'];

export class Farm {
  private snap: FarmSnapshot = { ...INITIAL };
  private listeners = new Set<() => void>();
  private abort: AbortController | null = null;
  private paused = false;
  private resumeWaiters: (() => void)[] = [];
  private wake: WakeLockSentinel | null = null;
  private rotation = 0;
  private featured = new Set<string>();
  /** View to show once the current pass draws its first frame (setup stays under the "next bowl" overlay). */
  private pendingView: Pick<FarmSnapshot, 'view' | 'viewNote'> | null = null;

  constructor(private dict: Dictionary) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  get = () => this.snap;
  private set(patch: Partial<FarmSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((fn) => fn());
  }
  private log(line: string): void {
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    this.set({ log: [`${stamp}  ${line}`, ...this.snap.log].slice(0, 60), message: line });
  }

  get running(): boolean {
    return this.snap.status === 'running' || this.snap.status === 'paused';
  }

  start(canvas: HTMLCanvasElement): void {
    if (this.running) return;
    this.abort = new AbortController();
    this.paused = false;
    this.set({ ...INITIAL, status: 'running', startedAt: Date.now(), phase: 'Starting', log: this.snap.log });
    void this.loop(canvas, this.abort.signal);
  }

  pause(): void {
    if (this.snap.status !== 'running') return;
    this.paused = true;
    this.set({ status: 'paused' });
  }

  resume(): void {
    if (this.snap.status !== 'paused') return;
    this.paused = false;
    this.set({ status: 'running' });
    this.resumeWaiters.splice(0).forEach((r) => r());
  }

  stop(): void {
    if (!this.running) return;
    this.set({ status: 'stopping', phase: 'Stopping' });
    this.abort?.abort();
    this.paused = false;
    this.resumeWaiters.splice(0).forEach((r) => r());
  }

  private gate = async (): Promise<void> => {
    while (this.paused) await new Promise<void>((r) => this.resumeWaiters.push(r));
  };

  private async keepAwake(on: boolean): Promise<void> {
    try {
      if (on && !this.wake && 'wakeLock' in navigator) {
        this.wake = await navigator.wakeLock.request('screen');
        this.wake.addEventListener('release', () => (this.wake = null));
      } else if (!on && this.wake) {
        await this.wake.release();
        this.wake = null;
      }
    } catch {
      /* not allowed (e.g. tab hidden): farming continues regardless */
    }
  }

  private onVisible = () => {
    if (!document.hidden && this.running) void this.keepAwake(true);
  };

  private async loop(canvas: HTMLCanvasElement, signal: AbortSignal): Promise<void> {
    await requestPersistence();
    await this.keepAwake(true);
    document.addEventListener('visibilitychange', this.onVisible);
    const lex = getLexicon(this.dict);
    this.featured = new Set((await listItems()).flatMap((i) => i.featuredWords));
    let consecutiveFailures = 0;
    try {
      for (;;) {
        if (signal.aborted) break;
        await this.gate();
        const s = getStudio();
        if (s.sessionMinutes > 0 && Date.now() - (this.snap.startedAt ?? Date.now()) > s.sessionMinutes * 60000) {
          this.log(`Session time limit reached (${s.sessionMinutes} min)`);
          break;
        }
        if (!(await this.roomForMore(s))) break;

        const personality = s.personality === 'rotate' ? ROTATION[this.rotation++ % ROTATION.length] : s.personality;
        const spec = { seed: studioSeed(), bot: { personality, skill: s.skill, seed: crypto.getRandomValues(new Uint32Array(1))[0] } };
        this.pendingView = null;
        this.set({ phase: `Simulating a round (${nameOf(personality)})`, progress: 0, view: 'sim', viewNote: `${nameOf(personality)} · ${skillName(s.skill)}` });
        let rec = await simulateRound(this.dict, lex, spec, { signal, pause: async () => (await this.gate(), await breathe()), yieldEvery: 12 });
        // An Inhuman round always carries a message: on the rare bowl that never offers the letters, play another.
        for (let tries = 0; s.skill === 'inhuman' && personality !== 'normal' && !rec.messages?.length && tries < 4; tries++) {
          this.log('No message could be spelled in that bowl: simulating another');
          spec.seed = studioSeed();
          rec = await simulateRound(this.dict, lex, spec, { signal, pause: async () => (await this.gate(), await breathe()), yieldEvery: 12 });
        }
        const novelty = (w: string) => (this.featured.has(w) ? 0.55 : 1);
        const moments = detectMoments(rec, s.weights, novelty);
        const q = roundQuality(moments);
        const best = moments[0];
        this.set({
          rounds: this.snap.rounds + 1, bestQuality: Math.max(this.snap.bestQuality, q),
          last: { personality: nameOf(personality), score: rec.summary.score, quality: q, words: rec.summary.words.length, best: best?.title ?? '—' },
        });
        if (q < s.minQuality) {
          this.set({ skipped: this.snap.skipped + 1 });
          this.log(`Skipped: quality ${q} < ${s.minQuality} (${rec.summary.score.toLocaleString()} pts, best: ${best?.title ?? '—'})`);
          await this.watch(rec, s, canvas, signal, `${nameOf(personality)} · not recording (quality ${q}, below ${s.minQuality})`);
          if (!s.continuous) break;
          continue;
        }
        this.log(`Keeper: quality ${q} · ${rec.summary.score.toLocaleString()} pts · ${best?.title ?? ''}`);

        try {
          if (s.output !== 'highlights') await this.renderRaw(rec, moments, q, s, canvas, signal);
          else await this.watch(rec, s, canvas, signal, `${nameOf(personality)} · quality ${q} · highlight clips are saved next`);
          if (s.output !== 'raw') {
            const clips = planClips(rec, moments, {
              minQuality: s.minQuality, maxClips: s.clipsPerRound, preSeconds: s.preSeconds, postSeconds: s.postSeconds, minSeconds: 10, maxSeconds: 45,
            });
            for (const [i, clip] of clips.entries()) {
              if (signal.aborted) break;
              if (!(await this.roomForMore(s))) break;
              await this.renderClipItem(rec, clip, s, canvas, signal, i + 1, clips.length);
            }
          }
          consecutiveFailures = 0;
        } catch (e) {
          if (isAbort(e)) break;
          consecutiveFailures++;
          this.set({ failures: this.snap.failures + 1 });
          this.log(`Recording failed: ${(e as Error).message ?? e}`);
          if (consecutiveFailures >= 3) {
            this.set({ status: 'error', phase: 'Stopped after repeated recording failures' });
            return;
          }
        }
        if (!s.continuous) break;
      }
    } catch (e) {
      if (!isAbort(e)) {
        this.log(`Farm error: ${(e as Error).message ?? e}`);
        this.set({ status: 'error', phase: 'Error' });
        return;
      }
    } finally {
      document.removeEventListener('visibilitychange', this.onVisible);
      await this.keepAwake(false);
      this.set({ view: 'idle', viewNote: '' });
      if (this.snap.status !== 'error') this.set({ status: 'idle', phase: signal.aborted ? 'Stopped' : 'Finished', progress: 0 });
    }
  }

  /** Storage and clip caps. Evicts low-quality non-favourites when needed; stops when that isn't enough. */
  private async roomForMore(s: StudioSettings): Promise<boolean> {
    const res = await enforceLimits(s.storageLimitMB * 1024 * 1024, s.maxClips);
    if (res.removed) this.log(`Freed space: removed ${res.removed} lower-quality video${res.removed === 1 ? '' : 's'}`);
    const u = await storageUsage();
    this.set({ storageMB: Math.round(u.bytes / 1048576) });
    if (!res.ok) {
      this.log('Storage or clip limit reached (favourites are never deleted). Farming stopped.');
      return false;
    }
    if (u.quota !== null && u.usage !== null && u.quota - u.usage < 400 * 1048576) {
      this.log('The browser is almost out of storage quota. Farming stopped.');
      return false;
    }
    return true;
  }

  private frameOptions(s: StudioSettings, rec: RoundRecord, clip: ClipPlan | null) {
    return {
      cursor: s.cursor,
      scanlines: s.scanlines,
      hook: clip && s.hookOverlay ? captionsForClip(rec, clip)[0]?.hook ?? null : null,
      callouts: clip && s.callouts ? clip.moments.flatMap((m) => (m.kind === 'word' ? m.words : [])) : [],
    };
  }

  /** Someone is looking at the stage with live view on (Farm tab open, browser tab visible). */
  private watching(canvas: HTMLCanvasElement): boolean {
    return getStudio().live && !document.hidden && canvas.isConnected;
  }

  private control(canvas: HTMLCanvasElement, signal: AbortSignal): RenderControl {
    return {
      canvas, signal, gate: this.gate, paused: () => this.paused,
      onProgress: (p) => {
        const v = this.pendingView;
        this.pendingView = null;
        this.set(v ? { ...v, progress: p } : { progress: p });
      },
      listen: () => getStudio().liveSound && canvas.isConnected,
    };
  }

  /** Live view of a round that isn't being recorded in full. Never fails the farm. */
  private async watch(rec: RoundRecord, s: StudioSettings, canvas: HTMLCanvasElement, signal: AbortSignal, note: string): Promise<void> {
    if (!this.watching(canvas)) return;
    this.set({ phase: 'Watching live', progress: 0 });
    this.pendingView = { view: 'watch', viewNote: note };
    try {
      await previewRound(this.dict, rec, this.frameOptions(s, rec, null), { dpr: dprFor(s), frame: s.frame, mix: s.mix }, {
        ...this.control(canvas, signal), stopWhen: () => !this.watching(canvas),
      });
    } catch (e) {
      if (isAbort(e)) throw e;
      this.log(`Live view failed: ${(e as Error).message ?? e}`);
    }
  }

  private async renderRaw(rec: RoundRecord, moments: Moment[], q: number, s: StudioSettings, canvas: HTMLCanvasElement, signal: AbortSignal): Promise<void> {
    this.set({ phase: 'Recording full round', progress: 0 });
    this.pendingView = { view: 'round', viewNote: `${nameOf(rec.spec.bot.personality)} · quality ${q}` };
    const best = moments.find((m) => m.kind === 'word');
    // With live view on, this recording is the live view (normal speed, with sound); otherwise full speed.
    // The video is identical either way: it's encoded on its own clock.
    const res = await renderClip(this.dict, rec, 0, rec.totalFrames, this.frameOptions(s, rec, null), settingsFor(s), {
      ...this.control(canvas, signal), realtime: () => this.watching(canvas), thumbFrame: best ? best.endF + 20 : undefined,
    });
    await this.save(rec, res, 'raw', q, moments, null);
  }

  private async renderClipItem(rec: RoundRecord, clip: ClipPlan, s: StudioSettings, canvas: HTMLCanvasElement, signal: AbortSignal, i: number, n: number): Promise<void> {
    this.pendingView = null;
    this.set({ phase: `Recording highlight ${i}/${n}`, progress: 0, view: 'clip', viewNote: `Highlight ${i}/${n} · ${clip.lead.title}` });
    // Clips are moments you've just watched: they always record at full speed (shown fast-forwarding).
    const res = await renderClip(this.dict, rec, clip.startF, clip.endF, this.frameOptions(s, rec, clip), settingsFor(s), {
      ...this.control(canvas, signal), listen: undefined, thumbFrame: clip.lead.endF + 12,
    });
    await this.save(rec, res, 'clip', clip.quality, clip.moments, clip);
  }

  private async save(rec: RoundRecord, res: RenderResult, kind: 'raw' | 'clip', quality: number, moments: Moment[], clip: ClipPlan | null): Promise<void> {
    const s = rec.summary;
    const lead = clip?.lead ?? moments.find((m) => m.kind === 'word') ?? moments[0];
    const words = (clip ? clip.moments : moments.slice(0, 3)).flatMap((m) => m.words.map((w) => w.word));
    const leadWords = lead?.words ?? [];
    const item: GalleryItem = {
      id: newId(), kind, createdAt: Date.now(),
      title: kind === 'raw' ? `Full round · ${s.score.toLocaleString()} pts` : lead?.title ?? 'Highlight',
      duration: res.duration, width: res.width, height: res.height, fps: res.fps, mime: res.mime, ext: res.ext, size: res.blob.size, codec: res.codec,
      quality, favorite: false, personality: rec.spec.bot.personality, skill: rec.spec.bot.skill, seed: rec.spec.seed, botSeed: rec.spec.bot.seed,
      stats: {
        score: s.score, words: s.words.length, longest: s.longest, rarest: s.rarest?.word ?? '', rarestTier: s.rarest?.tier ?? -1,
        maxCombo: comboMultiplier(s.maxComboLevel), goldenFound: s.goldenFound, golden: s.goldenFound ? s.golden : '',
      },
      moment: lead
        ? {
            kind: lead.kind, title: lead.title, words: leadWords.map((w) => w.word), longestLen: Math.max(0, ...leadWords.map((w) => w.word.length)),
            tier: Math.max(-1, ...leadWords.map((w) => w.tier)), combo: Math.max(1, ...leadWords.map((w) => comboMultiplier(w.comboLevel))),
          }
        : undefined,
      captions: clip ? captionsForClip(rec, clip) : captionsForRound(rec, moments),
      featuredWords: [...new Set(words)],
      thumb: res.thumb,
    };
    await saveItem(item, res.blob);
    for (const w of item.featuredWords) this.featured.add(w);
    const u = await storageUsage();
    this.set({ rendered: this.snap.rendered + 1, saved: this.snap.saved + 1, storageMB: Math.round(u.bytes / 1048576) });
    this.log(`Saved ${kind === 'raw' ? 'full round' : 'clip'}: ${item.title} (${(res.blob.size / 1048576).toFixed(1)} MB, ${res.ext.toUpperCase()} ${res.width}×${res.height}@${res.fps})`);
  }
}

export function settingsFor(s: StudioSettings) {
  return { dpr: dprFor(s), frame: s.frame, fps: s.fps, bitrate: bitrateFor(s), container: s.container, mix: s.mix } as const;
}

function nameOf(p: Personality): string {
  return PERSONALITIES.find((x) => x.id === p)?.name ?? p;
}

function skillName(k: Skill): string {
  return SKILLS.find((x) => x.id === k)?.name ?? k;
}

function isAbort(e: unknown): boolean {
  return (e as { name?: string })?.name === 'AbortError';
}
