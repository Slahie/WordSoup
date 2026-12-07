import { comboMultiplier } from '../../game/rules';
import type { BotConfig, Personality, Skill } from '../bot/profile';
import { FPS, type AudioCue, type RoundRecord, type WordMoment } from '../sim';
import { KIND_INFO, type ShortKind } from './kinds';

// What each session video type needs from a round, and how a recorded round is cut into that video. Pure and
// deterministic (no DOM), so the headless studio check can verify every cut.

/** Source frames [startF, endF) of the round. Several segments make jump cuts. */
export interface Segment {
  startF: number;
  endF: number;
}

/** A ridiculous word the camera zooms in on, then its score card. */
export interface Featured {
  word: WordMoment;
  zoomFrom: number;
  countF: number;
}

/** A hidden message: its words, and the frame its sentence box clears (a moment after it, or the end). */
export interface MessageLine {
  words: WordMoment[];
  text: string;
  until: number;
}

/** The edit applied on top of the gameplay. */
export type ShortFx =
  | { k: 'challenge'; countStartF: number; goF: number; best: WordMoment }
  | { k: 'ridiculous'; words: Featured[] }
  | { k: 'message'; lines: MessageLine[] }
  | { k: 'speedrun' };

export interface ShortCut {
  kind: ShortKind;
  /** A long cut (30–60 s) rather than the type's usual length. */
  long: boolean;
  segments: Segment[];
  /** Seconds of the start blended over the end, so the video loops seamlessly (0 = no loop). */
  loopSeconds: number;
  /** Jump cuts: the music plays on under the cuts instead of jumping with them. */
  continuousMusic: boolean;
  /** Sounds added by the edit (countdown beeps, the score count). */
  extraCues: AudioCue[];
  fx: ShortFx;
  /** Output length, seconds. */
  duration: number;
  /** One line describing what happens. */
  summary: string;
  /** Source frame for the thumbnail. */
  thumbF: number;
}

/** The challenge countdown starts this long after COOK (the COOK banner has cleared the bowl by then). */
export const CHALLENGE_LEAD = 1.3;
/** Seconds viewers get to find a word. */
export const CHALLENGE_SECONDS = 5;
/** How much slower the bot spells a hidden message, so every word can be read. */
export const MESSAGE_PACE = 1.6;
/** Ridiculous words: the score count-up after the serve. */
export const COUNT_DELAY = 0.35;
export const COUNT_SECONDS = 1.0;
/** Speedrun: seconds of the start blended over the end. */
export const LOOP_SECONDS = 0.4;
/** Some sessions are cut long, at random: this share of them, 30–60 s. */
export const LONG_CHANCE = 0.35;
export const LONG_MIN = 30;
export const LONG_MAX = 60;

export interface PlanOptions {
  long?: boolean;
  /** Seconds a long cut aims for (it may end a little sooner, on the moment). */
  target?: number;
}

/** Length range, seconds: the type's own, or the long one. */
export function lengthRange(kind: ShortKind, long = false): { min: number; max: number } {
  return long ? { min: LONG_MIN, max: LONG_MAX } : { min: KIND_INFO[kind].min, max: KIND_INFO[kind].max };
}

/** A random length for a long cut. */
export function longTarget(rand: () => number): number {
  return Math.round(34 + rand() * 24);
}

/** A ridiculous word's zoom starts this long before it is pressed; its card shows this long after it is served. */
const ZOOM_LEAD = 0.7;
export const CARD = COUNT_DELAY + COUNT_SECONDS + 2;
/** A message: the bot's stare before it, and how long the finished sentence stays up. */
export const STARE = 2.4;
const HOLD = 3.2;

const F = (s: number) => Math.round(s * FPS);
const fmt = (n: number) => n.toLocaleString('en-US');

/** The bot that plays a session of this type (bowl seed and bot seed are added by the caller). */
export function botFor(kind: ShortKind, rand: () => number): Omit<BotConfig, 'seed'> {
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];
  switch (kind) {
    case 'challenge':
      // Waits out the countdown, then finds good words quickly.
      return { personality: pick<Personality>(['longest', 'viral', 'score']), skill: 'master', startDelay: CHALLENGE_LEAD + CHALLENGE_SECONDS };
    case 'ridiculous':
      return { personality: pick<Personality>(['longest', 'rarest']), skill: pick<Skill>(['master', 'inhuman']) };
    case 'message':
      // Only the Inhuman bot spells messages.
      return { personality: pick<Personality>(['viral', 'score', 'longest', 'rarest']), skill: 'inhuman', messagePace: MESSAGE_PACE };
    case 'speedrun':
      return { personality: pick<Personality>(['speed', 'multiplier']), skill: 'inhuman' };
  }
}

/** Rounds to simulate before giving up on finding a usable moment of this type. */
export const ATTEMPTS: Record<ShortKind, number> = { challenge: 4, ridiculous: 8, message: 8, speedrun: 4 };

export function planShort(kind: ShortKind, rec: RoundRecord, o: PlanOptions = {}): ShortCut | null {
  const long = !!o.long;
  const { min, max } = lengthRange(kind, long);
  const target = long ? Math.min(max, Math.max(min, o.target ?? (min + max) / 2)) : max;
  switch (kind) {
    case 'challenge':
      return planChallenge(rec, long, target);
    case 'ridiculous':
      return planRidiculous(rec, long, target);
    case 'message':
      return planMessage(rec, long, target);
    case 'speedrun':
      return planSpeedrun(rec, long, target);
  }
}

/** How good a cut is, to choose between attempts (higher is better). */
export function cutScore(cut: ShortCut): number {
  const fx = cut.fx;
  if (fx.k === 'ridiculous') return fx.words.reduce((s, f) => s + absurdity(f.word), 0);
  if (fx.k === 'challenge') return fx.best.points;
  if (fx.k === 'message') return fx.lines.reduce((s, l) => s + 10 + l.words.length, 0);
  return 1;
}

/** Good enough to stop looking: a really long word; a long cut also wants more than one word or message. */
export function cutIsGreat(cut: ShortCut): boolean {
  const fx = cut.fx;
  if (fx.k === 'message') return !cut.long || fx.lines.length >= 2;
  if (fx.k !== 'ridiculous') return true;
  const great = fx.words.some(({ word: w }) => w.word.length >= 11 || (w.tier >= 3 && w.word.length >= 9));
  return great && (!cut.long || fx.words.length >= 2);
}

/** Whole output frames per segment, inside the round. */
export function fitSegments(segs: readonly Segment[], step: number, total: number): Segment[] {
  const out: Segment[] = [];
  for (const s of segs) {
    const start = Math.max(0, Math.min(total - 1, s.startF));
    let n = Math.ceil((s.endF - start) / step);
    if (start + n * step > total) n = Math.floor((total - start) / step);
    if (n > 0) out.push({ startF: start, endF: start + n * step });
  }
  return out;
}

const span = (segs: Segment[]) => segs.reduce((s, x) => s + x.endF - x.startF, 0);

// ---------- Video 1: interactive challenge ----------

export const challengeSummary = (best: WordMoment) => `Bot's best: ${best.word.toUpperCase()} +${fmt(best.points)}`;

function planChallenge(rec: RoundRecord, long: boolean, target: number): ShortCut | null {
  if (rec.endFrame < 0) return null;
  const { min, max } = lengthRange('challenge', long);
  const start = rec.startFrame + F(CHALLENGE_LEAD);
  const go = start + F(CHALLENGE_SECONDS);
  const post = F(1.9); // the word stays large in the word band for 1.8 s
  // The bot's best word that still fits (with its pop-up) inside the video (a long cut: inside its target length).
  const words = rec.words.filter((w) => w.frame > go && w.frame + post <= start + F(target));
  if (!words.length) return null;
  const best = words.reduce((a, b) => (b.points > a.points ? b : a));
  // A short ends on the best word; a long cut keeps playing and ends on the last word near its target length.
  const last = words[words.length - 1];
  const end = Math.min(start + F(max), Math.max(start + F(min), (long ? last : best).frame + post), rec.totalFrames);
  const extraCues: AudioCue[] = [];
  for (let k = 0; k < CHALLENGE_SECONDS; k++) extraCues.push({ f: start + F(k), e: { type: 'ui', name: 'ready' } });
  extraCues.push({ f: go, e: { type: 'ui', name: 'cook' } });
  return {
    kind: 'challenge', long, segments: [{ startF: start, endF: end }], loopSeconds: 0, continuousMusic: false, extraCues,
    fx: { k: 'challenge', countStartF: start, goF: go, best },
    duration: (end - start) / FPS, summary: challengeSummary(best), thumbF: start + F(1.6),
  };
}

// ---------- Video 2: ridiculous words ----------

/** A word worth a whole video on its own: very long, or rare and long, or legendary. */
export function isAbsurd(w: WordMoment): boolean {
  return w.word.length >= 10 || w.tier >= 3 || (w.tier >= 2 && w.word.length >= 8);
}

export function absurdity(w: WordMoment): number {
  return Math.max(0, w.word.length - 7) * 1.2 + w.tier * 2 + (w.golden ? 1 : 0) + Math.log10(Math.max(1, w.points));
}

function planRidiculous(rec: RoundRecord, long: boolean, target: number): ShortCut | null {
  const { min, max } = lengthRange('ridiculous', long);
  const post = F(CARD); // the count-up, then a beat to take it in
  const lead = F(ZOOM_LEAD);
  const span = long ? target : 16.5;
  const cap = long ? 5 : 1;
  const cands = rec.words.filter((w) => isAbsurd(w) && w.frame + post <= rec.totalFrames);
  const apart = (a: WordMoment, b: WordMoment) => b.beginFrame - lead >= a.frame + post || a.beginFrame - lead >= b.frame + post;
  let best: { score: number; start: number; end: number; chosen: WordMoment[] } | null = null;
  // Each absurd word in turn ends the video; the most absurd others that fit before it (each with room for its
  // own zoom and card) join it in a long cut.
  for (const anchor of cands) {
    let end = anchor.frame + post;
    const start = Math.max(0, end - F(span));
    if (end - start < F(min)) end = Math.min(rec.totalFrames, start + F(min));
    if (end - start > F(max)) continue;
    const others = cands
      .filter((w) => w !== anchor && w.beginFrame - lead >= start && w.frame + post <= end)
      .sort((a, b) => absurdity(b) - absurdity(a));
    const chosen = [anchor];
    for (const w of others) if (chosen.length < cap && chosen.every((c) => apart(c, w))) chosen.push(w);
    const score = chosen.reduce((s, w) => s + absurdity(w), 0);
    if (!best || score > best.score) best = { score, start, end, chosen };
  }
  if (!best) return null;
  const { start, end } = best;
  const chosen = [...best.chosen].sort((a, b) => a.frame - b.frame);
  const extraCues: AudioCue[] = [];
  const words: Featured[] = chosen.map((word) => {
    const countF = word.frame + F(COUNT_DELAY);
    for (let k = 0; k * 0.07 < COUNT_SECONDS; k++) extraCues.push({ f: countF + F(k * 0.07), e: { type: 'ui', name: 'tick' } });
    extraCues.push({ f: countF + F(COUNT_SECONDS), e: { type: 'ui', name: 'reveal' } });
    return { word, zoomFrom: Math.max(start, word.beginFrame - lead), countF };
  });
  const top = words.reduce((a, b) => (absurdity(b.word) > absurdity(a.word) ? b : a));
  const describe = (w: WordMoment) => `${w.word.toUpperCase()} (${[`${w.word.length} letters`, ['', 'uncommon', 'rare', 'legendary'][w.tier] ?? ''].filter(Boolean).join(', ')}) +${fmt(w.points)}`;
  return {
    kind: 'ridiculous', long, segments: [{ startF: start, endF: end }], loopSeconds: 0, continuousMusic: false, extraCues,
    fx: { k: 'ridiculous', words },
    duration: (end - start) / FPS,
    summary: words.length === 1 ? describe(top.word) : `${words.length} ridiculous words: ${words.map((f) => describe(f.word)).join(' · ')}`,
    thumbF: top.countF + F(COUNT_SECONDS + 0.2),
  };
}

// ---------- Video 3: hidden messages ----------

/** Every sentence the bot spelled, located in the round's words, in order. */
function messageLines(rec: RoundRecord): { words: WordMoment[]; text: string }[] {
  const out: { words: WordMoment[]; text: string }[] = [];
  for (const text of rec.messages ?? []) {
    const parts = text.toLowerCase().split(' ');
    const at = rec.words.findIndex((_, i) => parts.every((p, k) => rec.words[i + k]?.word === p));
    if (at >= 0) out.push({ words: rec.words.slice(at, at + parts.length), text: text.toUpperCase() });
  }
  return out.sort((a, b) => a.words[0].frame - b.words[0].frame);
}

function planMessage(rec: RoundRecord, long: boolean, target: number): ShortCut | null {
  const { min, max } = lengthRange('message', long);
  const lines = messageLines(rec);
  const first = (l: { words: WordMoment[] }) => l.words[0].beginFrame - F(STARE); // the bot stops and stares first
  const last = (l: { words: WordMoment[] }) => l.words[l.words.length - 1].frame;
  let best: { score: number; start: number; end: number; shown: typeof lines } | null = null;
  // Each sentence in turn ends the video; a long cut also takes in every earlier sentence that fits.
  for (const [a, anchor] of lines.entries()) {
    let end = Math.min(rec.totalFrames, last(anchor) + F(HOLD));
    if (end - first(anchor) > F(long ? target : max)) continue;
    // A moment of ordinary play first, as long as the video stays in range.
    let start = long ? Math.max(0, end - F(target)) : Math.max(0, end - F(max), Math.min(first(anchor) - F(1.5), end - F(min)));
    if (end - start < F(min)) end = Math.min(rec.totalFrames, start + F(min));
    start = Math.max(0, start);
    const shown = long ? lines.slice(0, a + 1).filter((l) => first(l) >= start) : [anchor];
    const score = shown.reduce((s, l) => s + 10 + l.words.length, 0);
    if (!best || score > best.score) best = { score, start, end, shown };
  }
  if (!best) return null;
  const { start, end, shown } = best;
  const out: MessageLine[] = shown.map((l, i) => ({ ...l, until: i + 1 < shown.length ? Math.min(shown[i + 1].words[0].beginFrame, last(l) + F(HOLD)) : end }));
  const quoted = out.map((l) => `“${l.text}”`);
  return {
    kind: 'message', long, segments: [{ startF: start, endF: end }], loopSeconds: 0, continuousMusic: false, extraCues: [],
    fx: { k: 'message', lines: out },
    duration: (end - start) / FPS,
    summary: `Spelled ${quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}` : quoted[0]}`,
    thumbF: Math.min(end - 1, last(out[0]) + F(1.5)),
  };
}

// ---------- Video 5: satisfying speedrun ----------

const LEAD_IN = 8; // frames before the press (the cursor arriving)
const FOLLOW = 14; // frames after the serve (the pop)
const JOIN = 10; // gaps up to this many frames are kept rather than cut

/** Each word from just before its press to just after its pop; short gaps kept, dead time cut. */
export function speedSegments(ws: readonly WordMoment[], tail = F(0.35)): Segment[] {
  const segs: Segment[] = [];
  for (const w of ws) {
    const s = w.beginFrame - LEAD_IN, e = w.frame + FOLLOW;
    const last = segs[segs.length - 1];
    if (last && s - last.endF <= JOIN) last.endF = Math.max(last.endF, e);
    else segs.push({ startF: s, endF: e });
  }
  if (segs.length) segs[segs.length - 1].endF += tail;
  return segs;
}

function planSpeedrun(rec: RoundRecord, long: boolean, target: number): ShortCut | null {
  const { min, max } = lengthRange('speedrun', long);
  const words = rec.words.filter((w) => rec.endFrame < 0 || w.frame <= rec.endFrame);
  let best: { score: number; ws: WordMoment[]; segs: Segment[]; dur: number } | null = null;
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 4; j < words.length; j++) {
      const ws = words.slice(i, j + 1);
      const segs = speedSegments(ws);
      if (segs[0].startF < 0 || segs[segs.length - 1].endF > rec.totalFrames) continue;
      const dur = span(segs) / FPS - LOOP_SECONDS;
      if (dur > max - 0.5) break;
      if (dur < min) continue;
      const top = Math.max(...ws.map((w) => w.comboLevel));
      const climb = top - ws[0].comboLevel;
      // Fast and dense, the heat climbing (ideally from the bottom all the way to ×3.0), and plenty of words.
      // A long cut also aims for its target length.
      const score = (ws.length / dur) * 4 + ws.length * 0.3 + climb * 1.5 + (top >= 5 ? 3 : 0) + (ws[0].comboLevel <= 2 ? 1 : 0) - (long ? Math.abs(dur - target) * 0.25 : 0);
      if (!best || score > best.score) best = { score, ws, segs, dur };
    }
  }
  if (!best) return null;
  const { ws, segs, dur } = best;
  const top = Math.max(...ws.map((w) => w.comboLevel));
  const last = segs[segs.length - 1];
  return {
    kind: 'speedrun', long, segments: segs, loopSeconds: LOOP_SECONDS, continuousMusic: true, extraCues: [], fx: { k: 'speedrun' },
    duration: dur, summary: `${ws.length} words in ${dur.toFixed(1)} s, heat up to ×${comboMultiplier(top).toFixed(1)}`,
    thumbF: Math.round((last.startF + last.endF) / 2),
  };
}
