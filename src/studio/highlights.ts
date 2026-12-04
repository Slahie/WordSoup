import { rarityName } from '../game/engine';
import { combineQuality, finalScoreFactor, wordFactors, type Factors, type QualityWeights } from './scoring';
import { FPS, type RoundRecord, type WordMoment } from './sim';
import { RESULTS_DELAY_SECONDS } from '../ui/hudModel';

// Finds the moments worth keeping in a simulated round and turns them into
// clip windows (10–45 s, 16:9), with context before and the full scoring
// animation after.

export type MomentKind = 'word' | 'streak' | 'final' | 'message';

export interface Moment {
  kind: MomentKind;
  quality: number; // 0..100
  factors: Factors;
  startF: number; // first frame of the action
  endF: number; // frame the last word was served
  words: WordMoment[];
  title: string;
}

export interface ClipOptions {
  minQuality: number;
  maxClips: number;
  preSeconds: number; // context before the action
  postSeconds: number; // after the serve: pop-up, banner, splash
  minSeconds: number;
  maxSeconds: number;
  /** 0..1 multiplier for words already featured in saved clips (avoids repetitive footage). */
  novelty?: (word: string) => number;
}

export const DEFAULT_CLIP_OPTIONS: ClipOptions = { minQuality: 80, maxClips: 3, preSeconds: 4.5, postSeconds: 2.8, minSeconds: 10, maxSeconds: 45 };

export interface ClipPlan {
  startF: number;
  endF: number;
  quality: number;
  moments: Moment[];
  /** The headline moment (drives captions). */
  lead: Moment;
  includesEnding: boolean;
}

const fmt = (n: number) => n.toLocaleString('en-US');

export function detectMoments(rec: RoundRecord, weights: QualityWeights, novelty: (w: string) => number = () => 1): Moment[] {
  const out: Moment[] = [];
  for (const w of rec.words) {
    const factors = wordFactors({ word: w.word, tier: w.tier, points: w.points, comboLevel: w.comboLevel, comboUp: w.comboUp, golden: w.golden, fun: w.fun, timeLeft: w.timeLeft, rapid: w.rapid });
    const q = combineQuality(factors, weights) * novelty(w.word);
    const tags = [`${w.word.length} letters`, w.tier > 0 ? rarityName(w.tier) : '', `+${fmt(w.points)}`, w.comboLevel > 1 ? `×${[1, 1.5, 2, 2.5, 3][w.comboLevel - 1].toFixed(1)}` : '', w.golden ? 'GOLDEN' : '', w.timeLeft < 2.5 ? `${w.timeLeft.toFixed(1)}s left` : '']
      .filter(Boolean).join(' · ');
    out.push({ kind: 'word', quality: Math.round(q * 10) / 10, factors, startF: w.beginFrame, endF: w.frame, words: [w], title: `${w.word.toUpperCase()} · ${tags}` });
  }

  // Rapid-fire bursts: the densest runs of 5+ words inside a 15 s window (clip-sized), non-overlapping.
  const WINDOW = 15 * FPS;
  const bursts: { i: number; j: number }[] = [];
  for (let i = 0; i < rec.words.length; i++) {
    let j = i;
    while (j + 1 < rec.words.length && rec.words[j + 1].frame - rec.words[i].beginFrame <= WINDOW) j++;
    if (j - i + 1 >= 5) bursts.push({ i, j });
  }
  bursts.sort((a, b) => b.j - b.i - (a.j - a.i));
  const taken: { i: number; j: number }[] = [];
  for (const b of bursts) {
    if (taken.length >= 2 || taken.some((t) => b.i <= t.j && b.j >= t.i)) continue;
    taken.push(b);
    const ws = rec.words.slice(b.i, b.j + 1);
    const n = ws.length;
    const pts = ws.reduce((s, w) => s + w.points, 0);
    const chef = ws.some((w) => w.comboUp && w.comboLevel >= 5);
    const factors: Factors = {
      length: 0, rarity: 0,
      points: Math.min(1, Math.max(0, Math.log(pts / 800) / Math.log(8))),
      multiplier: chef ? 1 : ws.some((w) => w.comboLevel >= 4) ? 0.4 : 0,
      timing: 0,
      entertainment: Math.min(1, Math.max(0, (n - 4) / 6)),
    };
    const secs = (ws[n - 1].frame - ws[0].beginFrame) / FPS;
    out.push({ kind: 'streak', quality: combineQuality(factors, weights), factors, startF: ws[0].beginFrame, endF: ws[n - 1].frame, words: ws, title: `${n} words in ${secs.toFixed(1)}s · +${fmt(pts)}` });
  }

  // Sentences the Inhuman bot spelled to the viewer: the most shareable thing in the round.
  for (const text of rec.messages ?? []) {
    const parts = text.toLowerCase().split(' ');
    const at = rec.words.findIndex((_, i) => parts.every((p, k) => rec.words[i + k]?.word === p));
    if (at < 0) continue;
    const ws = rec.words.slice(at, at + parts.length);
    const factors: Factors = { length: 0, rarity: 0, points: 0, multiplier: 0, timing: 0, entertainment: 1 };
    out.push({
      kind: 'message', quality: Math.max(95, combineQuality(factors, weights)), factors,
      // Start at the stare before the first word, which is part of the joke.
      startF: Math.max(rec.startFrame, ws[0].beginFrame - 2 * FPS), endF: ws[ws.length - 1].frame,
      words: ws, title: `“${text}” · spelled to the viewer`,
    });
  }

  // The ending: a big total, lots of words, a last-second word, the golden word reveal.
  const s = rec.summary;
  const last = rec.words[rec.words.length - 1];
  const factors: Factors = {
    length: 0,
    rarity: 0,
    points: finalScoreFactor(s.score),
    multiplier: 0,
    timing: last && last.timeLeft < 1.5 ? 1 : last && last.timeLeft < 3 ? 0.6 : 0,
    entertainment: Math.max(s.goldenFound ? 0.6 : 0, Math.min(1, Math.max(0, (s.words.length - 25) / 25))),
  };
  out.push({
    kind: 'final', quality: combineQuality(factors, weights), factors, startF: Math.max(rec.startFrame, rec.endFrame - 9 * FPS), endF: rec.endFrame,
    words: last ? [last] : [], title: `Final score ${fmt(s.score)} · ${s.words.length} words`,
  });
  return out.sort((a, b) => b.quality - a.quality);
}

/** One number for the round: the best moment, plus a little for depth. */
export function roundQuality(moments: Moment[]): number {
  const qs = moments.map((m) => m.quality).sort((a, b) => b - a);
  if (!qs.length) return 0;
  // Depth: a round with several good moments edges ahead of a one-hit round (at most a quarter of the gap to 100).
  const depth = Math.min(0.25, qs.slice(1, 4).reduce((s, q) => s + Math.max(0, q - 55), 0) / 300);
  return Math.min(100, Math.round((qs[0] + depth * (100 - qs[0])) * 10) / 10);
}

export function planClips(rec: RoundRecord, moments: Moment[], o: ClipOptions): ClipPlan[] {
  const endCard = rec.endFrame + Math.round(RESULTS_DELAY_SECONDS * FPS) + Math.round(3.4 * FPS);
  const clips: ClipPlan[] = [];
  for (const m of moments) {
    if (m.quality < o.minQuality || clips.length >= o.maxClips) break;
    const bigBanner = m.words.some((w) => w.golden || (w.comboUp && w.comboLevel >= 4));
    let start = m.startF - Math.round(o.preSeconds * FPS);
    let end = m.endF + Math.round((o.postSeconds + (bigBanner ? 0.4 : 0)) * FPS);
    // Near the end of the round: run on through TIME'S UP to the final score.
    const ending = m.kind === 'final' || rec.endFrame - m.endF < 12 * FPS;
    if (ending) end = Math.max(end, endCard);
    // Too short: more context first, then more after.
    const minF = Math.round(o.minSeconds * FPS), maxF = Math.round(o.maxSeconds * FPS);
    if (end - start < minF) start = end - minF;
    start = Math.max(0, start);
    if (end - start < minF) end = start + minF;
    end = Math.min(rec.totalFrames, end);
    if (end - start > maxF) start = end - maxF;

    // Overlaps a clip we already have: merge when it still fits, otherwise skip.
    const hits = clips.filter((c) => start < c.endF && end > c.startF);
    if (hits.length) {
      const hit = hits[0];
      const s2 = Math.min(hit.startF, start), e2 = Math.max(hit.endF, end);
      // Merge only when it still fits and doesn't grow into another clip.
      if (hits.length === 1 && e2 - s2 <= maxF && !clips.some((c) => c !== hit && s2 < c.endF && e2 > c.startF)) {
        hit.startF = s2;
        hit.endF = e2;
        hit.moments.push(m);
        hit.includesEnding ||= ending;
        hit.quality = Math.min(100, Math.round((hit.quality + 0.15 * (m.quality - 50 > 0 ? m.quality - 50 : 0)) * 10) / 10);
      }
      continue;
    }
    clips.push({ startF: start, endF: end, quality: m.quality, moments: [m], lead: m, includesEnding: ending });
  }
  return clips;
}
