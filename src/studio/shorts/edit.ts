import { BPM } from '../../audio/audio';
import { Rng } from '../../game/rng';
import { LETTER_COUNT } from '../../game/rules';
import { FPS, READY_FRAMES, type RoundRecord, type WordMoment } from '../sim';
import { CARD, STARE, challengeSummary, lengthRange, type Segment, type ShortCut } from './plan';

// The edit: how a session video is cut, like gaming content. The camera follows the mouse up close while words
// are spelled, then cuts to the full screen the moment a big word is served (the score and heat are up there),
// with quick full-screen cuts in between. Waits between words are jump-cut. Big moments cut on the action;
// every other cut lands on the song's beat. The same seed and style always give the same edit, and "Redo edits"
// asks for another one. Pure (no DOM), so the headless studio check can verify it.

export type EditStyle = 'punchy' | 'smooth' | 'hype';
/** Punchy: hard cuts. Smooth: the camera glides in, with fewer cuts. Hype: the most cuts, with a double cut on big words. */
export const EDIT_STYLES: readonly EditStyle[] = ['punchy', 'smooth', 'hype'];

export interface EditId {
  seed: number;
  style: EditStyle;
}

/** From output frame `at`: following the mouse, or the full screen. `glide` frames to get there (0 = a cut). */
export interface Shot {
  at: number;
  follow: boolean;
  glide: number;
}

/** A big word landing (output frame, world coordinates): the picture punches. */
export interface Hit {
  at: number;
  x: number;
  y: number;
}

export interface Edit extends EditId {
  shots: Shot[];
  hits: Hit[];
}

export type EditedCut = ShortCut & { edit: Edit };

const F = (s: number) => Math.round(s * FPS);
/** One beat of the song, in frames. The tune starts on COOK (see audioRender.ts). */
const BEAT = (FPS * 60) / BPM;
/** The zoom's glide, as it has always been. */
const GLIDE = F(0.4);
/** Shortest shot, so a quick cut can still be read. */
export const MIN_SHOT = F(0.4);
/** Seconds between quick full-screen cuts while following: at least, and up to this much more. */
const GAP: Record<EditStyle, [number, number]> = { punchy: [2.4, 1.6], smooth: [3.8, 2], hype: [1.7, 1.3] };
/** With too little play to fill a video, it runs shorter (down to this share of the type's minimum) rather than showing a wait. */
export const SHORTEST = 0.7;
/** Waits shorter than this are left alone. */
const MIN_TRIM = F(0.4);

/** A fresh edit, in a different style from the last one. */
export function newEdit(last?: EditId): EditId {
  const styles = EDIT_STYLES.filter((s) => s !== last?.style);
  return { seed: Math.floor(Math.random() * 2 ** 31), style: styles[Math.floor(Math.random() * styles.length)] };
}

const span = (segs: readonly Segment[]) => segs.reduce((s, x) => s + x.endF - x.startF, 0);

/** Source frame → output frame (a frame that was cut out maps to the cut). */
export function outFrame(segs: readonly Segment[], f: number): number {
  let n = 0;
  for (const s of segs) {
    if (f < s.startF) return n;
    if (f < s.endF) return n + f - s.startF;
    n += s.endF - s.startF;
  }
  return n;
}

/** The first beat at or after output frame `o`, in a video that opens on source frame `start` (the music plays on under jump cuts). */
function onBeat(start: number, o: number, per = 1): number {
  const b = BEAT / per;
  return Math.round(READY_FRAMES + Math.ceil((start + o - READY_FRAMES) / b - 1e-6) * b) - start;
}

/** Types whose waits are cut here. The others are planned with their cuts already in place. */
const TIGHTENED: ReadonlySet<ShortCut['kind']> = new Set(['challenge', 'ridiculous', 'message']);

export function applyEdit(plan: ShortCut, rec: RoundRecord, id: EditId): EditedCut {
  const segments = plan.segments.length === 1 && TIGHTENED.has(plan.kind) ? tighten(plan, rec) : plan.segments;
  const cut = plan.fx.k === 'challenge' ? withBest(plan, plan.fx, segments, rec) : plan;
  return {
    ...cut, segments, continuousMusic: cut.continuousMusic || segments.length > 1, duration: span(segments) / FPS - cut.loopSeconds,
    edit: { ...id, ...shoot(cut, segments, rec, id) },
  };
}

/** A tightened challenge may play on past the planned end: its best word is the best one now in the video. */
function withBest(cut: ShortCut, fx: Extract<ShortCut['fx'], { k: 'challenge' }>, segs: Segment[], rec: RoundRecord): ShortCut {
  const end = segs[segs.length - 1].endF;
  const best = rec.words.filter((w) => w.frame > fx.goF && w.frame + F(1) <= end).reduce((a, b) => (b.points > a.points ? b : a), fx.best);
  return { ...cut, fx: { ...fx, best }, summary: challengeSummary(best) };
}

// ---------- Jump cuts ----------

/** Source frames that must play uncut: the countdown, each featured word and its card, each message. */
function uncut(cut: ShortCut): [number, number][] {
  const fx = cut.fx;
  switch (fx.k) {
    case 'challenge':
      return [[fx.countStartF, fx.goF + F(0.9)]];
    case 'ridiculous':
      return fx.words.map((w) => [w.zoomFrom - F(0.75), w.word.frame + F(CARD)]);
    case 'message':
      return fx.lines.map((l) => [l.words[0].beginFrame - F(STARE), l.until]);
    default:
      return [];
  }
}

function tighten(cut: ShortCut, rec: RoundRecord): Segment[] {
  const { startF, endF } = cut.segments[0];
  const { min, max } = lengthRange(cut.kind, cut.long);
  const keep = uncut(cut);
  const trim = (start: number, end = endF, budget = end - start - F(min * SHORTEST)) => cutWaits(rec.words, start, end, keep, budget, cut.fx.k === 'challenge' ? cut.fx.goF + F(0.5) : undefined);
  if (cut.fx.k === 'challenge') {
    // The bot's thinking time goes, and the video plays on to a later word if that leaves it short.
    for (const w of rec.words) {
      const end = Math.max(endF, w.frame + F(1.9));
      if (end > rec.totalFrames || (rec.endFrame >= 0 && w.frame > rec.endFrame)) break;
      const segs = trim(startF, end, Infinity);
      if (span(segs) > F(max)) break;
      if (span(segs) >= F(min)) return segs;
    }
  }
  if (cut.fx.k === 'ridiculous') {
    // Open as the cursor goes for a word, as far back as it takes to fill the time saved with more play.
    let best: Segment[] | null = null;
    for (const w of rec.words.filter((x) => x.beginFrame - 10 >= 0 && x.beginFrame < keep[0][0]).reverse()) {
      const segs = trim(w.beginFrame - 10, endF, Infinity);
      if (span(segs) > F(max)) break;
      best = segs;
      if (span(segs) >= (cut.long ? endF - startF : F(min))) break;
    }
    if (best && span(best) >= F(min)) return best;
  }
  return trim(startF);
}

/** Cuts out the waits between words (`budget` frames at most): each cut leaves on a beat and comes back just before the next press. The first wait is the one the video opens on, or the one after `go`. */
function cutWaits(words: readonly WordMoment[], start: number, end: number, keep: [number, number][], budget: number, go = start): Segment[] {
  const segs: Segment[] = [];
  let from = start, out = 0;
  const first = words.findIndex((w) => w.frame > go);
  for (let i = first; i >= 0 && i < words.length; i++) {
    const served = i === first ? go : words[i - 1].frame, press = words[i].beginFrame;
    if (press >= end) break;
    // A featured moment plays out first, and the wait is cut up to where the next one starts.
    let leave = served + F(0.6);
    for (const [a, b] of keep) if (leave >= a && leave < b) leave = b;
    leave = from + onBeat(start, out + leave - from) - out;
    const back = Math.min(press - F(0.25), leave + budget, ...keep.filter(([, b]) => b > leave).map(([a]) => a));
    if (back - leave < MIN_TRIM) continue;
    segs.push({ startF: from, endF: leave });
    out += leave - from;
    budget -= back - leave;
    from = back;
  }
  segs.push({ startF: from, endF: end });
  return segs;
}

// ---------- Camera cuts ----------

/** A big word: the video cuts to the full screen as it is served, and stays there until `until`. */
interface Pivot {
  word: Pick<WordMoment, 'x' | 'y'>;
  at: number;
  until: number;
  /** The camera glides in here for it, from the full screen. */
  enter?: number;
}

function shoot(cut: ShortCut, segs: Segment[], rec: RoundRecord, id: EditId): { shots: Shot[]; hits: Hit[] } {
  // A full speedrun is left alone: one still shot of the game, like any run posted for real.
  if (cut.kind === 'run') return { shots: [{ at: 0, follow: false, glide: 0 }], hits: [] };
  const rng = new Rng(id.seed);
  const { style } = id;
  const fx = cut.fx;
  const total = span(segs), start = segs[0].startF;
  const o = (f: number) => outFrame(segs, f);
  const beat = (at: number, per = 1) => onBeat(start, at, per);
  const loop = F(cut.loopSeconds);

  // The moments each video type is about.
  const pivots: Pivot[] = [];
  if (fx.k === 'challenge') pivots.push({ word: fx.best, at: o(fx.best.frame), until: beat(o(fx.best.frame) + F(1.1)) });
  if (fx.k === 'ridiculous') for (const w of fx.words) pivots.push({ word: w.word, at: o(w.word.frame), until: beat(o(w.word.frame + F(CARD))), enter: o(w.zoomFrom) });
  if (fx.k === 'message') {
    for (const l of fx.lines) {
      const word = l.words[l.words.length - 1];
      pivots.push({ word, at: o(word.frame), until: beat(o(l.until)), enter: o(l.words[0].beginFrame - F(1.4)) });
    }
  }
  if (fx.k === 'versus') {
    for (const t of fx.turns.slice(1)) pivots.push({ word: { x: 0, y: 0 }, at: o(t.from), until: beat(o(t.from) + F(0.8)) });
    pivots.push({ word: rec.words[rec.words.length - 1], at: o(fx.tallyF), until: total });
  }
  if (fx.k === 'clear') {
    // The whole bowl stays in view for the last letters.
    let left = LETTER_COUNT;
    const few = rec.words.find((w) => (left -= w.word.length) <= 14);
    if (few && few !== fx.last) pivots.push({ word: few, at: o(few.frame), until: o(fx.last.frame) });
    pivots.push({ word: fx.last, at: o(fx.last.frame), until: total });
  }
  if (fx.k === 'customer') for (const c of fx.customers) pivots.push({ word: c.served, at: o(c.served.frame), until: beat(o(c.until)) });
  // The full screen opens the video (a challenge: until viewers have had their turn) and closes it.
  const open = fx.k === 'challenge' ? o(fx.goF) + F(0.9) : beat(loop + F(0.6));
  const close = Math.min(total - F(loop ? 0.9 : 0.6), rec.endFrame >= 0 ? o(rec.endFrame) : total);

  // Then the best of the rest, with room around each: top heat, rare words, big scores.
  const inside = rec.words.filter((w) => segs.some((s) => w.frame >= s.startF && w.frame < s.endF));
  const most = Math.max(1, ...inside.map((w) => w.points));
  const worth = (w: WordMoment) => (w.comboUp && w.comboLevel === 5 ? 40 : 0) + (w.tier >= 2 ? 25 : 0) + (w.points / most) * 12 + rng.next() * 10;
  const ranked = inside.map((word) => ({ word, score: worth(word) })).sort((a, b) => b.score - a.score);
  let extra = Math.floor(total / F(style === 'smooth' ? 7 : 5));
  for (const { word } of ranked) {
    const at = o(word.frame), until = beat(at + F(0.6 + rng.next() * 0.4));
    if (extra <= 0) break;
    if (at < open + F(1.2) || until > close - F(0.5)) continue;
    if (pivots.some((p) => at < p.until + F(1.4) && until > (p.enter ?? p.at) - F(1.4))) continue;
    pivots.push({ word, at, until });
    extra--;
  }
  pivots.sort((a, b) => a.at - b.at);

  const shots: Shot[] = [{ at: 0, follow: false, glide: 0 }];
  const hits: Hit[] = [];
  const put = (at: number, follow: boolean, glide = 0) => {
    const last = shots[shots.length - 1];
    if (last.follow === follow) return;
    // Too soon after the last change: undo that one instead.
    if (shots.length > 1 && at - last.at < MIN_SHOT) shots.pop();
    else shots.push({ at, follow, glide });
  };
  const glideIn = style === 'smooth' ? GLIDE : 0;
  const serves = inside.map((w) => o(w.frame));
  const gap = () => F(GAP[style][0] + rng.next() * GAP[style][1]);
  /** Follows the mouse from `a` to `b`, with quick cuts to the full screen: as a word is served if one is close, else on the beat. */
  const follow = (a: number, b: number, glide: number) => {
    if (b - a < F(0.9)) return;
    put(a, true, glide);
    for (let next = a + gap(); next < b - F(1); ) {
      const from = serves.find((s) => s >= next - F(0.3) && s <= next + F(0.6)) ?? beat(next);
      const to = beat(from + MIN_SHOT);
      if (to > b - F(0.6)) break;
      put(from, false);
      put(to, true, glideIn);
      next = to + gap();
    }
  };

  let t = open;
  for (const p of pivots) {
    if (p.enter !== undefined) {
      const enter = Math.max(p.enter, t);
      follow(t, enter - F(0.7), glideIn);
      put(Math.max(t, enter - F(0.7)), false);
      follow(enter, p.at, GLIDE);
    } else follow(t, p.at, glideIn);
    put(p.at, false);
    hits.push({ at: p.at, x: p.word.x, y: p.word.y });
    // In, out, on the half beats.
    const a = beat(p.at + F(0.27), 2), b = beat(a + 2, 2);
    if (style === 'hype' && p.enter === undefined && b + MIN_SHOT <= Math.min(p.until, close)) shots.push({ at: a, follow: true, glide: 0 }, { at: b, follow: false, glide: 0 });
    t = p.until;
  }
  follow(t, close, glideIn);
  put(close, false);
  return { shots, hits };
}
