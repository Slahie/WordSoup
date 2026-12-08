import type { Pt } from '../../game/input';
import { RARITY, comboMultiplier, COMBO_MULTIPLIERS } from '../../game/rules';
import { DEFAULT_WEIGHTS, combineQuality, wordFactors } from '../scoring';
import { Obstacles, PLAN_CLEARANCE, ROUTE_CLEARANCE, dist, route } from './geometry';
import { letterCounts, type Lexicon } from './lexicon';
import { approachTime, findTime, legTime, type SkillProfile } from './profile';
import { hashString } from '../../game/rng';

// Word choice: which word to spell next, and which letter instances to use.
//
// 1. Scan the whole dictionary for words the visible letters can spell (count
//    signature + bitmask rejects), scoring each with an optimistic bound.
// 2. Visit the best candidates in bound order (branch and bound) and, for each,
//    beam-search the cheapest set of letter instances with a clear drag path
//    (straight, or one detour waypoint), keeping clear of every other letter by
//    more than the game's drag hit radius.
// 3. Score the real plan (time to spell it, heat it will earn, points) with the
//    current objective, and keep the best.

export interface BotLetter {
  id: number;
  ch: string;
  x: number;
  y: number;
}

export type PlanMode =
  | 'score' // points per second
  | 'speed' // words per second
  | 'longest' // the longest word available
  | 'rarest' // the rarest vocabulary
  | 'build' // fast words to climb the heat ladder
  | 'cash' // the biggest word while at high heat
  | 'viral' // the most entertaining word
  | 'simple' // an everyday player's word: common, short, the first decent one they notice
  | 'finale'; // a huge word for the last second (time budget given separately)

export interface PlanContext {
  /** Letters the bot may use (visible, fully surfaced). */
  letters: BotLetter[];
  /** Everything a drag must avoid (every letter in the bowl). Defaults to `letters`. */
  obstacles?: BotLetter[];
  cursor: Pt;
  timeLeft: number;
  comboLevel: number;
  comboTimer: number;
  found: ReadonlySet<string>;
  /** Letters to leave in the bowl (planned for a later word). */
  reserve: Uint8Array | null;
  /** Words to avoid this time (e.g. a plan that just failed). */
  avoid?: ReadonlySet<string>;
  /** Only for 'finale': seconds available for approach + drag. */
  budget?: number;
  minLen?: number;
  maxLen?: number;
  /** Never play a word worth more than this (the Normal Human's score cap). */
  maxPoints?: number;
  /** Varies which word an everyday player happens to notice ('simple'). */
  salt?: number;
}

export interface WordPlan {
  wi: number;
  word: string;
  ids: number[];
  /** Detour waypoints for each leg (ids[i] → ids[i+1]), or null for a straight drag. */
  waypoints: (Pt[] | null)[];
  /** A message word: it must be spelled, so drags may wind between the letters. */
  deep?: boolean;
  approachDist: number;
  dragLen: number;
  tThink: number;
  tApproach: number;
  tDrag: number;
  /** Think + approach + drag + hold. */
  tau: number;
  level: number;
  points: number;
  utility: number;
}

interface Seg {
  len: number;
  w: Pt[] | null;
}

interface BeamState {
  ids: number[];
  ws: (Pt[] | null)[];
  legs: number[]; // length of each leg
  cost: number;
  len: number;
}

const TIER_W = [0.5, 3, 8, 16];
/** How readily a viewer recognises a word of each tier (for watchable footage). */
const RECOGNISE = [1, 0.85, 0.55, 0.6];
const WINDOW_MARGIN = 0.25;
/** Beam width when drags may wind between letters (each candidate leg costs a route search). */
const DEEP_BEAM = 5;

export class Planner {
  private known: Uint8Array;

  constructor(private lex: Lexicon, private prof: SkillProfile, vocabularySeed: number) {
    // This player's vocabulary: fixed for the bot seed, so each simulated player knows different words.
    this.known = new Uint8Array(lex.size);
    const salt = hashString(`vocab:${vocabularySeed}`);
    for (let i = 0; i < lex.size; i++) {
      const len = lex.len[i];
      let p = prof.know[lex.tier[i]] ?? 0;
      if (len > prof.longFrom) p *= Math.pow(prof.longDecay, len - prof.longFrom);
      const h = (Math.imul(i + 1, 0x9e3779b1) ^ salt) >>> 0;
      const r = ((Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0) % 100000) / 100000;
      this.known[i] = r < p ? 1 : 0;
    }
  }

  thinkTime(len: number): number {
    return findTime(this.prof, len);
  }

  /** Choose the best word under `mode`, or null when nothing feasible fits. */
  plan(ctx: PlanContext, mode: PlanMode): WordPlan | null {
    const lex = this.lex, prof = this.prof;
    const avail = letterCounts(ctx.letters.map((l) => l.ch)).counts;
    if (ctx.reserve) for (let k = 0; k < 26; k++) avail[k] = Math.max(0, avail[k] - ctx.reserve[k]);
    let availMask = 0;
    for (let k = 0; k < 26; k++) if (avail[k]) availMask |= 1 << k;

    const lens = lengthRange(mode, prof, ctx);
    const K = mode === 'finale' || mode === 'longest' ? Math.max(prof.topK, 400) : prof.topK;
    const heap = new MinHeap(K);
    for (let L = lens.min; L <= lens.max; L++) {
      const bucket = lex.byLength[L];
      if (!bucket) continue;
      for (let j = 0; j < bucket.length; j++) {
        const i = bucket[j];
        if (lex.tier[i] > prof.maxTier || !this.known[i]) continue;
        if (!lex.formable(i, avail, availMask)) continue;
        const w = lex.words[i];
        if (ctx.found.has(w) || ctx.avoid?.has(w)) continue;
        if (ctx.maxPoints !== undefined && this.points(i, 1) > ctx.maxPoints) continue;
        const b = this.bound(i, mode, ctx);
        if (b > 0) heap.push(i, b);
      }
    }
    const cands = heap.sortedDesc();
    if (!cands.length) return null;

    const byChar = groupByChar(ctx.letters);
    const obs = new Obstacles(ctx.obstacles ?? ctx.letters);
    const cache = new Map<number, Seg | null>();
    const byId = new Map(ctx.letters.map((l) => [l.id, l]));

    let best: WordPlan | null = null;
    for (const [i, bound] of cands) {
      if (best && bound <= best.utility) break;
      const word = lex.words[i].toUpperCase();
      const a = assign(word, byChar, byId, obs, ctx.cursor, prof.beam, cache);
      if (!a) continue;
      const p = this.evaluate(i, a, mode, ctx);
      if (p && (!best || p.utility > best.utility)) best = p;
    }
    return best;
  }

  /**
   * Plan one specific word (a word of a message, an order), ignoring the reserve. Null when it can't be spelled right
   * now; `wind` false only looks for simple drags, which is much quicker.
   */
  planExact(word: string, ctx: PlanContext, wind = true): WordPlan | null {
    const i = this.lex.index.get(word);
    if (i === undefined || ctx.found.has(word)) return null;
    const byId = new Map(ctx.letters.map((l) => [l.id, l]));
    const byChar = groupByChar(ctx.letters), obs = new Obstacles(ctx.obstacles ?? ctx.letters), beam = Math.max(this.prof.beam, 16);
    // Simple drags when the bowl allows it; otherwise wind between the letters.
    const a = assign(word.toUpperCase(), byChar, byId, obs, ctx.cursor, beam, new Map()) ??
      (wind ? assign(word.toUpperCase(), byChar, byId, obs, ctx.cursor, DEEP_BEAM, new Map(), [], true) : null);
    const plan = a ? this.evaluate(i, a, 'score', ctx) : null;
    if (plan) plan.deep = true;
    return plan;
  }

  /**
   * Re-plan the letter instances for a word already chosen (letters have moved). Optionally the first
   * letter is fixed (the one the cursor is about to press).
   */
  reassign(
    word: string, letters: BotLetter[], obstacles: BotLetter[], cursor: Pt, prefix: number[] = [], deep = false,
  ): { ids: number[]; waypoints: (Pt[] | null)[]; legs: number[]; approachDist: number } | null {
    const byChar = new Map<string, BotLetter[]>();
    const byId = new Map<number, BotLetter>();
    for (const l of [...letters, ...obstacles]) {
      if (byId.has(l.id)) continue;
      byId.set(l.id, l);
    }
    for (const l of letters) {
      const arr = byChar.get(l.ch);
      if (arr) arr.push(l);
      else byChar.set(l.ch, [l]);
    }
    for (let k = 0; k < prefix.length; k++) if (byId.get(prefix[k])?.ch !== word[k]) return null;
    const obs = new Obstacles(obstacles), beam = Math.max(this.prof.beam, 16);
    const a = assign(word, byChar, byId, obs, cursor, beam, new Map(), prefix) ??
      (deep ? assign(word, byChar, byId, obs, cursor, DEEP_BEAM, new Map(), prefix, true) : null);
    return a ? { ids: a.ids, waypoints: a.ws, legs: a.legs, approachDist: a.approach } : null;
  }

  /** Static points for word i at a heat level. */
  points(i: number, level: number): number {
    return Math.round(this.lex.base[i] * RARITY[this.lex.tier[i]].mult * comboMultiplier(level));
  }

  private nextLevel(ctx: PlanContext, tau: number): number {
    const alive = ctx.comboLevel > 0 && ctx.comboTimer - tau > WINDOW_MARGIN;
    return alive ? Math.min(ctx.comboLevel + 1, COMBO_MULTIPLIERS.length) : 1;
  }

  private minTau(len: number): number {
    const p = this.prof;
    return this.thinkTime(len) + p.approachA + (len - 1) * legTime(p, 6) + p.hold;
  }

  private bound(i: number, mode: PlanMode, ctx: PlanContext): number {
    const len = this.lex.len[i];
    const tau = mode === 'finale' ? 1 : this.minTau(len);
    if (mode !== 'finale' && tau + 0.2 > ctx.timeLeft) return 0;
    const level = ctx.comboLevel > 0 ? Math.min(ctx.comboLevel + 1, 5) : 1;
    return this.utility(i, mode, ctx, tau, level, true);
  }

  private utility(i: number, mode: PlanMode, ctx: PlanContext, tau: number, level: number, optimistic: boolean): number {
    const lex = this.lex;
    const len = lex.len[i], tier = lex.tier[i];
    const pts = this.points(i, level);
    const fits = optimistic || ctx.comboLevel === 0 || ctx.comboTimer - tau > WINDOW_MARGIN;
    switch (mode) {
      case 'score':
        return pts / (tau + 0.25);
      case 'speed':
        return ((1 + 0.2 * (len - 3)) * RECOGNISE[tier] * RECOGNISE[tier]) / tau + pts / 50000;
      case 'longest':
        return (len >= 7 ? len * len * len : len * len) / (tau + 3) + pts / 100000;
      case 'rarest':
        return (TIER_W[tier] * (1 + 0.1 * len) + (lex.fun[i] ? 1.5 : 0)) / (tau + 2) + pts / 100000;
      case 'build':
        return ((fits ? 1 : 0.15) * (1 + 0.15 * (len - 3)) * RECOGNISE[tier]) / tau;
      case 'cash':
        return (pts / (tau + 1.5)) * (fits ? 1 : 0.2);
      case 'viral': {
        const q = combineQuality(
          wordFactors({ word: lex.words[i], tier, points: pts, comboLevel: level, comboUp: level > ctx.comboLevel, fun: !!lex.fun[i], timeLeft: 99, rapid: 0 }),
          DEFAULT_WEIGHTS,
        ) / 100;
        return ((q * q * 6 + pts / 700) / (tau + 1.2)) * (fits ? 1 : 0.35) * RECOGNISE[tier];
      }
      case 'finale':
        return pts * Math.sqrt(RECOGNISE[tier]) * (1 + (lex.fun[i] ? 0.2 : 0));
      case 'simple': {
        // People notice everyday words, short ones first, and not always the best one on the board.
        const h = (Math.imul(i + 1, 0x9e3779b1) ^ (ctx.salt ?? 0)) >>> 0;
        const noticed = 0.45 + (((Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0) % 1000) / 1000);
        // Mostly everyday words; an odd one only now and then.
        const everyday = lex.common[i] ? 1 : 0.12;
        return (everyday * (len === 3 ? 0.85 : len === 5 ? 1.1 : 1) * noticed) / (tau + 0.6);
      }
    }
  }

  private evaluate(i: number, a: BeamState & { approach: number }, mode: PlanMode, ctx: PlanContext): WordPlan | null {
    const p = this.prof;
    const len = this.lex.len[i];
    const tThink = this.thinkTime(len);
    const tApproach = approachTime(p, a.approach);
    let tDrag = 0;
    for (const l of a.legs) tDrag += legTime(p, l);
    const tau = tThink + tApproach + tDrag + p.hold;
    if (mode === 'finale') {
      if (tApproach + tDrag > (ctx.budget ?? Infinity)) return null;
    } else if (tau + 0.2 > ctx.timeLeft) return null;
    const level = this.nextLevel(ctx, tau);
    if (ctx.maxPoints !== undefined && this.points(i, level) > ctx.maxPoints) return null;
    const utility = this.utility(i, mode, ctx, tau, level, false);
    return {
      wi: i, word: this.lex.words[i].toUpperCase(), ids: a.ids, waypoints: a.ws, approachDist: a.approach, dragLen: a.len,
      tThink, tApproach, tDrag, tau, level, points: this.points(i, level), utility,
    };
  }
}

function lengthRange(mode: PlanMode, prof: SkillProfile, ctx: PlanContext): { min: number; max: number } {
  const cap = Math.min(prof.maxLen, ctx.maxLen ?? 15);
  let min = ctx.minLen ?? 3;
  let max = cap;
  switch (mode) {
    case 'speed':
    case 'simple':
      max = Math.min(cap, 5);
      break;
    case 'build':
      max = Math.min(cap, 5);
      break;
    case 'longest':
      min = Math.max(min, 5);
      break;
    case 'finale':
    case 'cash':
      min = Math.max(min, 5);
      break;
  }
  return { min, max: Math.max(min, max) };
}

function groupByChar(letters: BotLetter[]): Map<string, BotLetter[]> {
  const byChar = new Map<string, BotLetter[]>();
  for (const l of letters) {
    const arr = byChar.get(l.ch);
    if (arr) arr.push(l);
    else byChar.set(l.ch, [l]);
  }
  return byChar;
}

/** Beam search over letter instances for `word`, with a clear path between consecutive letters. */
function assign(
  word: string, byChar: Map<string, BotLetter[]>, byId: Map<number, BotLetter>, obs: Obstacles, cursor: Pt, beamW: number,
  cache: Map<number, Seg | null>, prefix: number[] = [], deep = false,
): (BeamState & { approach: number }) | null {
  let beam: BeamState[] = [];
  if (prefix.length) {
    // Letters already selected stay; only the rest of the word is re-planned.
    beam.push({ ids: [...prefix], ws: prefix.slice(1).map(() => null), legs: prefix.slice(1).map(() => 0), cost: 0, len: 0 });
  } else {
    const first = byChar.get(word[0]);
    if (!first) return null;
    for (const l of first) beam.push({ ids: [l.id], ws: [], legs: [], cost: dist(cursor, l) * 0.35, len: 0 });
  }
  for (let k = Math.max(1, prefix.length); k < word.length; k++) {
    const layer = byChar.get(word[k]);
    if (!layer) return null;
    const next: BeamState[] = [];
    for (const s of beam) {
      const prevId = s.ids[s.ids.length - 1];
      // Leaving the last selected letter, the drag starts from the cursor (which sits on it).
      const prev = k === prefix.length && prefix.length ? { ...byId.get(prevId)!, x: cursor.x, y: cursor.y } : byId.get(prevId)!;
      for (const l of layer) {
        if (s.ids.includes(l.id)) continue;
        const seg = segment(prev, l, obs, k === prefix.length ? new Map() : cache, deep);
        if (!seg) continue;
        next.push({ ids: [...s.ids, l.id], ws: [...s.ws, seg.w], legs: [...s.legs, seg.len], cost: s.cost + seg.len + (seg.w ? 4 : 0), len: s.len + seg.len });
      }
    }
    if (!next.length) return null;
    next.sort((a, b) => a.cost - b.cost);
    beam = next.slice(0, beamW);
  }
  const best = beam[0];
  return { ...best, approach: dist(cursor, byId.get(best.ids[0])!) };
}

function segment(a: BotLetter, b: BotLetter, obs: Obstacles, cache: Map<number, Seg | null>, deep: boolean): Seg | null {
  const key = a.id * 8192 + b.id;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const skip = (id: number) => (id === a.id || id === b.id ? 0 : undefined);
  let res: Seg | null = null;
  if (obs.segmentClear(a, b, PLAN_CLEARANCE, skip)) res = { len: dist(a, b), w: null };
  else {
    const w = obs.detour(a, b, PLAN_CLEARANCE, skip);
    if (w) res = { len: dist(a, w) + dist(w, b), w: [w] };
    else if (deep) {
      const ws = route(obs, a, b, ROUTE_CLEARANCE, skip);
      if (ws) res = { len: pathLength(a, ws, b), w: ws.length ? ws : null };
    }
  }
  cache.set(key, res);
  return res;
}

export function pathLength(a: Pt, ws: Pt[] | null, b: Pt): number {
  let len = 0, prev = a;
  for (const w of ws ?? []) {
    len += dist(prev, w);
    prev = w;
  }
  return len + dist(prev, b);
}

/** Fixed-capacity min-heap of (index, score), keeping the K best scores. */
class MinHeap {
  private idx: Int32Array;
  private val: Float64Array;
  private n = 0;
  constructor(private cap: number) {
    this.idx = new Int32Array(cap);
    this.val = new Float64Array(cap);
  }
  push(i: number, v: number): void {
    if (this.n < this.cap) {
      let k = this.n++;
      this.idx[k] = i;
      this.val[k] = v;
      while (k > 0) {
        const p = (k - 1) >> 1;
        if (this.val[p] <= this.val[k]) break;
        this.swap(p, k);
        k = p;
      }
    } else if (v > this.val[0]) {
      this.idx[0] = i;
      this.val[0] = v;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1;
        let m = k;
        if (l < this.n && this.val[l] < this.val[m]) m = l;
        if (r < this.n && this.val[r] < this.val[m]) m = r;
        if (m === k) break;
        this.swap(m, k);
        k = m;
      }
    }
  }
  private swap(a: number, b: number): void {
    const ti = this.idx[a]; this.idx[a] = this.idx[b]; this.idx[b] = ti;
    const tv = this.val[a]; this.val[a] = this.val[b]; this.val[b] = tv;
  }
  sortedDesc(): [number, number][] {
    const out: [number, number][] = [];
    for (let k = 0; k < this.n; k++) out.push([this.idx[k], this.val[k]]);
    return out.sort((a, b) => b[1] - a[1]);
  }
}
