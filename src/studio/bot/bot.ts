import type { Pt } from '../../game/input';
import type { Body } from '../../game/physics';
import { Rng } from '../../game/rng';
import { CONTAIN_RADIUS, LETTER_RADIUS } from '../../game/rules';
import type { GameSession, SessionEvent } from '../../game/session';
import { BACKTRACK_CLEARANCE, LIVE_CLEARANCE, Obstacles, dist, route } from './geometry';
import { DOUBLE_SECONDS } from '../../game/orders';
import { splitLetters } from './clear';
import { AWKWARD, letterCounts, type Lexicon } from './lexicon';
import { playableMessages, waitFor } from './messages';
import { CurvePath, hermite, minJerk } from './motion';
import { Planner, pathLength, type BotLetter, type PlanContext, type PlanMode, type WordPlan } from './planner';
import { NORMAL_SCORE_CAP, approachTime, effectiveProfile, legTime, type BotConfig, type SkillProfile } from './profile';

// The Soup Studio bot. It sees what a player sees (letter positions and motion,
// the score, the clock, the heat meter) and plays with a cursor, through the
// same SelectionInput hit-testing as a mouse. It never reads the bowl's
// starter word or the upcoming replacement letters.

/** The slice of SelectionInput the bot uses (so a recorder can sit in between). */
export interface InputLike {
  readonly pressed: boolean;
  press(p: Pt, touch: boolean, now: number): boolean;
  move(points: Pt[], now: number): void;
  release(): void;
}

export interface BotCursor {
  x: number; // world coordinates (art px, bowl centre = 0,0)
  y: number;
  down: boolean;
}

export interface BotStats {
  decisions: number;
  served: number;
  rejected: number;
  slips: number; // an unintended letter was picked up and undone
  aborts: number; // a drag had to be released early
  planMs: number;
}

type State =
  | { k: 'idle' }
  | { k: 'think'; t0: number; until: number; from: Pt; to: Pt; plan: WordPlan | null }
  | { k: 'approach'; t0: number; T: number; from: Pt; bow: number; plan: WordPlan }
  | { k: 'drag'; plan: WordPlan; leg: number; t0: number; T: number; from: Pt | null; wp: Pt[] | null; m0: number; tension: number; stuckSince: number | null; lastT: number; replans: number }
  | { k: 'correct'; plan: WordPlan; good: number; t0: number; from: Pt }
  | { k: 'hold'; plan: WordPlan; until: number }
  | { k: 'follow'; t0: number; from: Pt; dir: Pt };

const REST: Pt = { x: 96, y: 42 }; // on the counter, right of the bowl
const SURFACED = 0.35; // letters younger than this (sim s) are still surfacing: don't plan with them

/** When the first message may begin (round seconds), and the pause before hunting for the next one. */
const MESSAGE_FROM = 3;
const MESSAGE_GAP = 2.5;
/** With nothing said by this point, the bot plays quick words to turn the letters over faster. */
const CHURN_FROM = 30;
/** Seconds a line of n words needs: the stare, then each word. */
const messageTime = (n: number) => 3 + 1.5 * n;

/** Clear the Bowl: how often the bot ends up stuck with one last letter. */
const LONELY_CHANCE = 0.35;

interface Message {
  words: string[];
  /** Every letter is in the bowl: it is being spelled now, with nothing in between. */
  locked: boolean;
  /** Decisions in a row where the next word had no clear path. */
  stuck: number;
}

export class Bot {
  readonly cursor: BotCursor = { x: REST.x, y: REST.y, down: false };
  readonly stats: BotStats = { decisions: 0, served: 0, rejected: 0, slips: 0, aborts: 0, planMs: 0 };
  private readonly prof: SkillProfile;
  private readonly planner: Planner;
  private readonly rng: Rng;
  private st: State = { k: 'idle' };
  private reserve: Uint8Array | null = null;
  private avoid = new Set<string>();
  private finale = { armed: false, releaseLeft: 0.6, est: 3.2, active: false, done: false };
  private wander: { t0: number; T: number; from: Pt; to: Pt } | null = null;
  private off: () => void;
  /** Sentences spelled this round (Inhuman only). */
  readonly messages: string[] = [];
  /** Each line with its letter counts and this round's fondness for it (so rounds differ in what they chase). */
  private readonly lines: { words: string[]; need: Uint8Array; taste: number }[];
  private readonly lineWords = new Set<string>();
  private msg: Message | null = null;
  private msgReserve: Uint8Array | null = null;
  private msgDoneAt = -99;
  /** How the next think should look: a long still stare before a message, a short beat between its words. */
  private beat: 'stare' | 'word' | 'after' | null = null;

  /** Clear the Bowl: the words that use up every letter, and how many letters they leave behind. */
  private split: { words: string[]; leave: number; size: number } | null = null;
  /** Angry Customer: the ticket being worked on, words served before it, and wrong dishes to serve first. */
  private ticket = { word: '', from: 0, wrong: 0 };

  constructor(private session: GameSession, private input: InputLike, private lex: Lexicon, readonly cfg: BotConfig) {
    this.prof = effectiveProfile(cfg);
    this.planner = new Planner(lex, this.prof, cfg.seed);
    this.rng = new Rng(cfg.seed);
    const lines = cfg.skill === 'inhuman' && cfg.personality !== 'normal' && !cfg.job ? playableMessages(lex) : [];
    const taste = new Rng(cfg.seed ^ 0x5eed);
    this.lines = lines.map((words) => ({ words, need: letterCounts(words.join('')).counts, taste: 0.5 + taste.next() * 1.5 }));
    for (const words of lines) for (const w of words) this.lineWords.add(w);
    this.off = session.on((e: SessionEvent) => {
      if (e.type === 'word') this.stats.served++;
      else if (e.type === 'reject') this.stats.rejected++;
    });
  }

  dispose(): void {
    this.off();
  }

  /** Advance one frame. t = seconds on the recording clock. Call before session.update(). */
  step(t: number): void {
    const s = this.session;
    if (s.status === 'over') {
      if (this.input.pressed) this.input.release();
      this.cursor.down = false;
      this.st = { k: 'idle' };
      this.drift(t, REST);
      return;
    }
    // Hands off while paused, and during a challenge's countdown (startDelay), so viewers get their turn first.
    if (s.status !== 'playing' || s.paused || s.elapsed < (this.cfg.startDelay ?? 0)) {
      this.drift(t, REST);
      return;
    }
    switch (this.st.k) {
      case 'idle':
        this.startThink(t, false);
        break;
      case 'think':
        this.think(t, this.st);
        break;
      case 'approach':
        this.approach(t, this.st);
        break;
      case 'drag':
        this.drag(t, this.st);
        break;
      case 'correct':
        this.correct(t, this.st);
        break;
      case 'hold':
        this.hold(t, this.st);
        break;
      case 'follow':
        this.follow(t, this.st);
        break;
    }
  }

  // ---------- Perception ----------

  private body(id: number): Body | undefined {
    return this.session.world.byId(id);
  }

  private pos(b: Body): Pt {
    return { x: b.rx, y: b.ry };
  }

  /** What the bot can see, `h` seconds ahead (letters drift with the current while not selecting). */
  private view(h: number): { letters: BotLetter[]; obstacles: BotLetter[] } {
    const w = this.session.world;
    const lim = CONTAIN_RADIUS - LETTER_RADIUS;
    const letters: BotLetter[] = [], obstacles: BotLetter[] = [];
    for (const b of w.bodies) {
      let x = b.rx + b.vx * h, y = b.ry + b.vy * h;
      const d = Math.hypot(x, y);
      if (d > lim) {
        x *= lim / d;
        y *= lim / d;
      }
      const l = { id: b.id, ch: b.ch, x, y };
      obstacles.push(l);
      if (w.time - b.born >= SURFACED) letters.push(l);
    }
    return { letters, obstacles };
  }

  private context(h: number, extra: Partial<PlanContext> = {}): PlanContext {
    const s = this.session;
    const v = this.view(h);
    return {
      letters: v.letters,
      obstacles: v.obstacles,
      cursor: { x: this.cursor.x, y: this.cursor.y },
      timeLeft: s.timeLeft,
      comboLevel: s.comboLevel,
      comboTimer: s.comboTimer,
      found: new Set(s.found.map((f) => f.word)),
      reserve: addCounts(this.reserve, this.msgReserve),
      // Never spend a word of any message on something else.
      avoid: this.lineWords.size ? new Set([...this.avoid, ...this.lineWords]) : this.avoid,
      ...extra,
    };
  }

  // ---------- Decisions ----------

  private plan(mode: PlanMode, extra: Partial<PlanContext> = {}): WordPlan | null {
    const t0 = now();
    const h = this.prof.think + 0.4;
    const p = this.planner.plan(this.context(h, extra), mode);
    this.stats.planMs += now() - t0;
    this.stats.decisions++;
    return p;
  }

  private decide(): WordPlan | null {
    this.finale.active = false;
    if (this.cfg.job === 'clear') return this.clear();
    // Should the letters not split into words, any quick word will do: the next one splits what is left again.
    if (this.cfg.job === 'run') return this.clear() ?? this.plan('speed');
    if (this.cfg.job === 'customer') {
      if (this.session.order) return this.customer(this.session.order);
      // Between customers: a breather, quick words for double points, then hands free for the next one.
      const left = this.session.doubleTimer;
      return left > 2.5 && left < DOUBLE_SECONDS - 2 ? this.plan('build') : null;
    }
    if (this.lines.length) {
      const m = this.message();
      if (m !== undefined) return m;
    }
    switch (this.cfg.personality) {
      case 'normal':
        return this.normal();
      case 'score':
        return this.plan('score');
      case 'speed':
        return this.plan('speed');
      case 'longest':
        return this.plan('longest') ?? this.plan('score');
      case 'rarest':
        return this.plan('rarest') ?? this.plan('score');
      case 'multiplier':
        return this.multiplier();
      case 'clutch': {
        const f = this.clutch('score', 15);
        return f !== undefined ? f : this.plan('score');
      }
      case 'viral':
        return this.viral();
    }
  }

  /** Uses up every letter in the bowl, the easiest word to drag first (or all but one hard letter). */
  private clear(): WordPlan | null {
    const s = this.session, size = s.world.bodies.length;
    const found = new Set(s.found.map((f) => f.word));
    const left = (): string[] => (this.split?.words ?? []).filter((w) => !found.has(w));
    // A slip can serve a word that wasn't planned: split what is left again.
    if (!this.split || (this.split.size !== size && left().join('').length + this.split.leave !== size)) {
      const letters = s.world.bodies.map((b) => b.ch), seed = this.cfg.seed + size;
      const run = this.cfg.job === 'run';
      const first = !run && new Rng(this.cfg.seed ^ 0xc1ea).next() < LONELY_CHANCE ? 1 : 0;
      let made: { words: string[]; leave: number } | null = null;
      for (const leave of run ? ([0] as const) : first ? ([1, 0] as const) : ([0, 1] as const)) {
        const words: string[] | null = made ? null : splitLetters(this.lex, letters, leave, seed, found);
        if (words) made = { words, leave };
      }
      this.split = { ...(made ?? { words: [], leave: size }), size };
    }
    let words: string[] = left().filter((w) => !this.avoid.has(w));
    if (!words.length) {
      this.avoid.clear();
      words = left();
    }
    const ctx = this.context(this.prof.think + 0.4);
    this.stats.decisions++;
    for (const wind of [false, true]) {
      let best: WordPlan | null = null;
      for (const w of words) {
        const p = this.planner.planExact(w, ctx, wind);
        if (p && (!best || p.tau / p.word.length < best.tau / best.word.length)) best = p;
        if (wind && best) break;
      }
      if (best) return best;
    }
    return null;
  }

  /** The kitchen's worst waiter: a few dishes that only look like the order, then the order. */
  private customer(order: string): WordPlan | null {
    const s = this.session;
    if (this.ticket.word !== order) this.ticket = { word: order, from: s.found.length, wrong: 2 + this.rng.int(2) };
    const ctx = this.context(this.prof.think + 0.4);
    this.stats.decisions++;
    if (s.found.length - this.ticket.from < this.ticket.wrong) {
      for (const w of this.lookalikes(order, ctx)) {
        const p = this.planner.planExact(w, ctx, false);
        if (p) return p;
      }
    }
    return this.planner.planExact(order, ctx);
  }

  /** Words most easily mistaken for `order`, spelled without using up the letters it needs. */
  private lookalikes(order: string, ctx: PlanContext): string[] {
    const lex = this.lex;
    const spare = letterCounts(ctx.letters.map((l) => l.ch)).counts, need = letterCounts(order).counts;
    let mask = 0;
    for (let k = 0; k < 26; k++) {
      spare[k] = Math.max(0, spare[k] - need[k]);
      if (spare[k]) mask |= 1 << k;
    }
    const out: { w: string; score: number }[] = [];
    for (const n of [order.length, order.length - 1, order.length + 1]) {
      for (const i of lex.byLength[n]) {
        const w = lex.words[i];
        if (lex.tier[i] > 1 || w === order || ctx.found.has(w) || this.avoid.has(w) || AWKWARD.has(w) || !lex.formable(i, spare, mask)) continue;
        let same = 0;
        for (let k = 0; k < n; k++) if (w[k] === order[k]) same += k === 0 ? 1.5 : 1;
        out.push({ w, score: same * 2 + lex.common[i] * 1.5 + (lex.tier[i] === 0 ? 1 : 0) - (n === order.length ? 0 : 1) });
      }
    }
    return out.sort((a, b) => b.score - a.score || (a.w < b.w ? -1 : 1)).slice(0, 25).map((x) => x.w);
  }

  /** An everyday player: common short words, never past the score cap (it just keeps looking instead). */
  private normal(): WordPlan | null {
    const room = NORMAL_SCORE_CAP - this.session.score;
    if (room < 30) return null;
    return this.plan('simple', { maxPoints: room, salt: this.rng.int(0x7fffffff) });
  }

  /**
   * Inhuman only: spell a sentence to whoever is watching. While hunting, the bot keeps the letters of the
   * nearest-complete line and plays its personality with the rest (new letters fill in what's missing).
   * Once every letter is in the bowl the line is locked and spelled word after word. Returns undefined when
   * the personality should decide.
   */
  private message(): WordPlan | null | undefined {
    const s = this.session;
    const found = new Set(s.found.map((f) => f.word));
    const m = this.msg;
    if (m?.locked) {
      const next = m.words.find((w) => !found.has(w));
      if (!next) {
        this.messages.push(m.words.join(' ').toUpperCase());
        this.msg = null;
        this.msgReserve = null;
        this.msgDoneAt = s.elapsed;
        this.beat = 'after';
        return undefined;
      }
      const plan = this.planner.planExact(next, this.context(this.prof.think + 0.4));
      this.stats.decisions++;
      if (plan) {
        m.stuck = 0;
        this.beat ??= 'word';
        return plan;
      }
      // Boxed in: wait for the soup to open a path, but don't stall for ever.
      if (++m.stuck > 30) {
        this.msg = null;
        this.msgReserve = null;
        return undefined;
      }
      return null;
    }
    const drop = () => {
      this.msg = null;
      this.msgReserve = null;
      return undefined;
    };
    if (s.elapsed < MESSAGE_FROM || s.elapsed - this.msgDoneAt < MESSAGE_GAP) return drop();
    // Letters on offer (minus any the personality is saving for itself).
    const avail = letterCounts(this.view(0).letters.map((l) => l.ch)).counts;
    if (this.reserve) for (let k = 0; k < 26; k++) avail[k] = Math.max(0, avail[k] - this.reserve[k]);
    // Lines still possible this round: not said, no word already used, and enough time to finish.
    const open = this.lines
      .filter((line) => !line.words.some((w) => found.has(w)) && s.timeLeft > messageTime(line.words.length))
      .map((line) => ({ ...line, wait: waitFor(line.need, avail) }));
    if (!open.length) return drop();
    // Any line that can be spelled right now is spelled right now.
    const ready = open.filter((o) => o.wait === 0);
    if (ready.length) {
      const pick = ready.reduce((a, b) => (b.taste * b.words.join('').length > a.taste * a.words.join('').length ? b : a));
      this.msg = { words: pick.words, locked: true, stuck: 0 };
      this.msgReserve = null;
      this.beat = 'stare';
      return this.message();
    }
    // Otherwise keep the letters of the line closest to complete, and let new letters fill in the rest.
    const cost = (o: (typeof open)[number]) => o.wait / (this.messages.length ? 1 : o.taste);
    let target = open.reduce((a, b) => (cost(b) < cost(a) ? b : a));
    const current = m && open.find((o) => o.words === m.words);
    if (current && cost(current) < cost(target) * 1.6) target = current;
    this.msg = { words: target.words, locked: false, stuck: 0 };
    const keep = new Uint8Array(26);
    for (let k = 0; k < 26; k++) keep[k] = Math.min(target.need[k], avail[k]);
    this.msgReserve = keep;
    // Nothing said yet and time is passing: quick words bring new letters sooner.
    if (!this.messages.length && s.elapsed > CHURN_FROM) return this.plan('build') ?? undefined;
    return undefined;
  }

  /** Climb the heat ladder with quick words while saving the letters for a big one, then cash it in at ×3.0. */
  private multiplier(): WordPlan | null {
    const s = this.session;
    const next = s.comboLevel > 0 && s.comboTimer > 0.8 ? s.comboLevel + 1 : 1;
    if (next >= 5) {
      this.reserve = null;
      return this.plan('cash') ?? this.plan('score');
    }
    if (!this.reserve || s.comboLevel === 0) {
      const saved = this.reserve;
      this.reserve = null;
      const big = this.plan('cash', { comboLevel: 4, comboTimer: 99 });
      this.reserve = big ? letterCounts(big.word).counts : saved;
    }
    return this.plan('build') ?? this.plan('score');
  }

  private viral(): WordPlan | null {
    const s = this.session;
    const f = this.clutch('viral', 13);
    if (f !== undefined) return f;
    if (s.elapsed < 24 && s.comboLevel < 4) return this.plan('build') ?? this.plan('score');
    const r = this.rng.next();
    const mode: PlanMode = r < 0.14 ? 'longest' : r < 0.26 ? 'rarest' : 'viral';
    return this.plan(mode) ?? this.plan('viral') ?? this.plan('score');
  }

  /**
   * The last-second play. Returns undefined outside the finale window. Inside it: plan a huge word, keep its
   * letters, play fillers that finish in time, then spell the big word and hold it until the final second.
   */
  private clutch(fill: PlanMode, armAt: number): WordPlan | null | undefined {
    const s = this.session;
    const F = this.finale;
    const left = s.timeLeft;
    if (F.done) return null;
    if (left > armAt) return undefined;
    if (!F.armed) {
      F.armed = true;
      F.releaseLeft = 0.5 + this.rng.next() * 0.3;
      this.reserve = null;
      const big = this.plan('finale', { budget: 4.2, comboLevel: Math.max(s.comboLevel, 4), comboTimer: 99 });
      if (big) {
        this.reserve = letterCounts(big.word).counts;
        F.est = big.tApproach + big.tDrag;
      }
    }
    const startLeft = F.releaseLeft + 1.4 + F.est + 0.3;
    if (left - startLeft > 1.0) {
      // A filler that finishes before the finale keeps the heat alive; a quick short word if nothing else fits.
      const filler = this.plan(fill, { timeLeft: left - startLeft }) ?? this.plan('build', { timeLeft: left - startLeft });
      if (filler) return filler;
    }
    this.reserve = null;
    const budget = left - F.releaseLeft - 0.9 - 0.25;
    const fin = budget > 0.8 ? this.plan('finale', { budget }) : null;
    if (fin) {
      F.active = true;
      return fin;
    }
    return this.plan('score');
  }

  // ---------- States ----------

  private startThink(t: number, quick: boolean): void {
    const plan = this.decide();
    const from = { x: this.cursor.x, y: this.cursor.y };
    let dur: number;
    let to: Pt;
    const beat = this.beat;
    // A stare or beat waits for the word it belongs to (the next word may not have a clear path yet).
    if (plan || beat === 'after') this.beat = null;
    if (plan && beat === 'stare') {
      // It has noticed you. Everything stops for a moment.
      dur = 1.3 + this.rng.next() * 0.5;
      to = { x: from.x + (this.rng.next() - 0.5) * 0.6, y: from.y + (this.rng.next() - 0.5) * 0.6 };
    } else if (plan && beat === 'word') {
      dur = (0.32 + this.rng.next() * 0.18) * (this.cfg.messagePace ?? 1);
      const first = this.body(plan.ids[0]);
      const fp = first ? this.pos(first) : from;
      to = { x: from.x + (fp.x - from.x) * 0.2, y: from.y + (fp.y - from.y) * 0.2 };
    } else if (beat === 'after') {
      // Let the sentence sink in before carrying on as if nothing happened.
      dur = (1.2 + this.rng.next() * 0.4) * (this.cfg.messagePace ?? 1) + (plan ? plan.tThink : 0);
      to = { x: from.x + (this.rng.next() - 0.5) * 0.6, y: from.y + (this.rng.next() - 0.5) * 0.6 };
    } else if (plan) {
      dur = this.finale.active ? 0.18 + this.rng.next() * 0.1 : (quick ? 0.12 : plan.tThink) + this.rng.next() * this.prof.jitter;
      const first = this.body(plan.ids[0]);
      const fp = first ? this.pos(first) : from;
      // Eyes on the word: the cursor drifts a little toward where it will start.
      to = { x: from.x + (fp.x - from.x) * 0.3 + (this.rng.next() - 0.5) * 4, y: from.y + (fp.y - from.y) * 0.3 + (this.rng.next() - 0.5) * 4 };
    } else {
      dur = 0.3 + this.rng.next() * 0.2;
      // Stuck with the last letter of the bowl: circle it, as if staring would help.
      const last = this.cfg.job === 'clear' && this.session.world.bodies.length === 1 ? this.pos(this.session.world.bodies[0]) : null;
      if (last) dur += 0.35;
      to = this.wanderPoint(last ?? from);
    }
    // Everyday players drift off now and then.
    if (plan && !beat && this.cfg.personality === 'normal' && this.rng.next() < 0.14) dur += 1.2 + this.rng.next() * 1.8;
    this.st = { k: 'think', t0: t, until: t + dur, from, to, plan };
  }

  private think(t: number, st: Extract<State, { k: 'think' }>): void {
    const k = minJerk((t - st.t0) / Math.max(0.05, st.until - st.t0));
    this.moveTo({ x: st.from.x + (st.to.x - st.from.x) * k, y: st.from.y + (st.to.y - st.from.y) * k }, t);
    if (t < st.until) return;
    const plan = st.plan;
    if (!plan) return this.startThink(t, false);
    // The bowl moved while we were thinking: re-fit the word to where the letters will be when we arrive.
    const firstNow = this.body(plan.ids[0]);
    const h = approachTime(this.prof, firstNow ? dist(this.cursor, this.pos(firstNow)) : 30);
    const v = this.view(h);
    const re = this.planner.reassign(plan.word, v.letters, v.obstacles, this.cursor, [], plan.deep);
    if (!re) {
      this.avoid.add(plan.word.toLowerCase());
      return this.startThink(t, true);
    }
    Object.assign(plan, { ids: re.ids, waypoints: re.waypoints });
    const first = this.body(plan.ids[0]);
    if (!first) return this.startThink(t, true);
    const d = dist(this.cursor, this.pos(first));
    let tDrag = 0;
    for (const l of re.legs) tDrag += legTime(this.prof, l);
    const T = approachTime(this.prof, d);
    if (!this.finale.active && T + tDrag + this.prof.hold + 0.15 > this.session.timeLeft) return this.startThink(t, true);
    this.st = { k: 'approach', t0: t, T, from: { x: this.cursor.x, y: this.cursor.y }, bow: (this.rng.next() - 0.5) * 0.22, plan };
  }

  private approach(t: number, st: Extract<State, { k: 'approach' }>): void {
    const b = this.body(st.plan.ids[0]);
    if (!b) return this.startThink(t, true);
    const target = this.pos(b);
    const s = (t - st.t0) / st.T;
    const e = minJerk(s);
    const dx = target.x - st.from.x, dy = target.y - st.from.y;
    const L = Math.hypot(dx, dy) || 1;
    const off = st.bow * L * Math.sin(Math.PI * e);
    this.moveTo({ x: st.from.x + dx * e + (-dy / L) * off, y: st.from.y + dy * e + (dx / L) * off }, t);
    if (s < 1) return;

    // On the letter: final check with the live bowl, then press.
    const v = this.view(0);
    const re = this.planner.reassign(st.plan.word, v.letters, v.obstacles, target, [b.id], st.plan.deep);
    if (!re) {
      this.avoid.add(st.plan.word.toLowerCase());
      return this.startThink(t, true);
    }
    if (!this.input.press(target, false, t * 1000)) return this.startThink(t, true);
    this.cursor.down = true;
    if (this.session.selection[0]?.id !== b.id) {
      // Landed on a different letter: let go (a single letter is just a cancel) and look again.
      this.letGo(t);
      return;
    }
    Object.assign(st.plan, { ids: re.ids, waypoints: re.waypoints });
    this.startLeg(t, st.plan, 0, null, st.plan.waypoints[0] ?? null);
  }

  private startLeg(t: number, plan: WordPlan, leg: number, from: Pt | null, wp: Pt[] | null): void {
    const a = from ?? this.letterPos(plan.ids[leg]);
    const b = this.letterPos(plan.ids[leg + 1]);
    if (!a || !b) return this.abort(t);
    const len = pathLength(a, wp, b);
    const m0 = leg === 0 && !from ? 0 : from ? 0.3 : 0.6;
    this.st = { k: 'drag', plan, leg, t0: t, T: legTime(this.prof, len), from, wp, m0, tension: 1, stuckSince: null, lastT: t, replans: 0 };
  }

  private letterPos(id: number): Pt | null {
    const b = this.body(id);
    return b ? this.pos(b) : null;
  }

  /** Number of leading selected letters that match the plan. */
  private matched(plan: WordPlan): number {
    const sel = this.session.selection;
    let m = 0;
    while (m < sel.length && m < plan.ids.length && sel[m].id === plan.ids[m]) m++;
    return m;
  }

  private drag(t: number, st: Extract<State, { k: 'drag' }>): void {
    const { plan, leg } = st;
    const sel = this.session.selection;
    if (!this.session.selecting) return this.abort(t);
    const m = this.matched(plan);
    if (sel.length > m) {
      // Picked up a letter we didn't mean to. Undo it the way a person would: back onto the previous letter.
      if (sel.length === m + 1 && m >= 1) {
        this.stats.slips++;
        this.st = { k: 'correct', plan, good: m, t0: t, from: { x: this.cursor.x, y: this.cursor.y } };
        return;
      }
      return this.abort(t);
    }
    if (m < leg + 1) {
      if (m < 1) return this.abort(t);
      return this.startLeg(t, plan, m - 1, { x: this.cursor.x, y: this.cursor.y }, null);
    }

    const last = leg + 2 >= plan.ids.length;
    const tgt = this.body(plan.ids[leg + 1]);
    if (!tgt) return this.abort(t);
    const a = st.from ?? this.letterPos(plan.ids[leg]);
    if (!a) return this.abort(t);
    const b = this.pos(tgt);
    const ctrl = st.wp ? [a, ...st.wp, b] : [a, b];
    const prev = leg > 0 && !st.from ? this.letterPos(plan.ids[leg - 1]) : null;
    const nextLetter = !last ? this.letterPos(plan.ids[leg + 2]) : null;
    const after = (!last && plan.waypoints[leg + 1]?.[0]) || nextLetter;
    const s = (t - st.t0) / st.T;
    const u = hermite(s, st.m0, last ? 0 : 0.6);
    const dtFrame = t - st.lastT;
    st.lastT = t;

    // Keep the path clear of every letter we must not touch, using where they are right now.
    const obs = new Obstacles(this.session.world.bodies.map((o) => ({ id: o.id, x: o.rx, y: o.ry })));
    const selIds = new Set(sel.map((x) => x.id));
    const backId = sel.length >= 2 ? sel[sel.length - 2].id : -1;
    const skip = (id: number) => (id === backId ? BACKTRACK_CLEARANCE : selIds.has(id) || id === tgt.id ? 0 : undefined);
    let path: CurvePath | null = null;
    for (const k of [1, 0.5, 0]) {
      if (k > st.tension) continue;
      const c = new CurvePath(ctrl, prev, after, k);
      if (obs.polylineClear(c.from(u), LIVE_CLEARANCE, skip)) {
        path = c;
        st.tension = k;
        break;
      }
    }
    if (!path) {
      const here = { x: this.cursor.x, y: this.cursor.y };
      if (obs.segmentClear(here, b, LIVE_CLEARANCE + 0.3, skip)) return this.startLeg(t, plan, leg, here, null);
      const w = obs.detour(here, b, LIVE_CLEARANCE + 0.4, skip);
      if (w) return this.startLeg(t, plan, leg, here, [w]);
      if (plan.deep) {
        // A message word is not given up: wind through whatever gaps the soup leaves.
        const ws = route(obs, here, b, LIVE_CLEARANCE + 0.3, skip);
        if (ws?.length) return this.startLeg(t, plan, leg, here, ws);
      }
      // That letter is cut off: pick other instances for the rest of the word, keeping what's selected.
      if (st.replans < (plan.deep ? 8 : 3) && this.replanRest(t, plan, sel.map((x) => x.id))) return;
      // Boxed in for now: wait for the soup to open a gap. The leg's clock pauses while we wait.
      st.stuckSince ??= t;
      st.t0 += dtFrame;
      if (t - st.stuckSince > (plan.deep ? 2.5 : 0.7)) return this.abort(t);
      return;
    }
    st.stuckSince = null;
    this.moveTo(path.at(u), t);
    if (s < 1) return;
    if (this.matched(plan) < leg + 2) return; // not picked up yet: let the next frame sort it out
    if (last) {
      // A message word is held a little longer at a slower pace, so it can be read before it is served.
      const linger = plan.deep ? ((this.cfg.messagePace ?? 1) - 1) * 0.4 : 0;
      this.st = { k: 'hold', plan, until: t + this.prof.hold * (0.8 + this.rng.next() * 0.5) + linger };
      return;
    }
    this.startLeg(t, plan, leg + 1, null, plan.waypoints[leg + 1] ?? null);
  }

  /** Re-plan the remaining letters from the current selection. Returns false when nothing works. */
  private replanRest(t: number, plan: WordPlan, prefix: number[]): boolean {
    const v = this.view(0);
    const re = this.planner.reassign(plan.word, v.letters, v.obstacles, { x: this.cursor.x, y: this.cursor.y }, prefix, plan.deep);
    if (!re) return false;
    const replans = this.st.k === 'drag' ? this.st.replans + 1 : 1;
    Object.assign(plan, { ids: re.ids, waypoints: re.waypoints });
    const leg = prefix.length - 1;
    this.startLeg(t, plan, leg, { x: this.cursor.x, y: this.cursor.y }, re.waypoints[leg] ?? null);
    if (this.st.k === 'drag') this.st.replans = replans;
    return true;
  }

  private correct(t: number, st: Extract<State, { k: 'correct' }>): void {
    const sel = this.session.selection;
    if (!this.session.selecting) return this.abort(t);
    if (sel.length === st.good && this.matched(st.plan) === st.good) {
      // Undone. The letter we brushed is still in the way, so re-plan the rest of the word around it.
      if (this.replanRest(t, st.plan, sel.map((x) => x.id))) return;
      return this.startLeg(t, st.plan, st.good - 1, { x: this.cursor.x, y: this.cursor.y }, null);
    }
    if (t - st.t0 > 1.0) return this.abort(t);
    const back = this.letterPos(st.plan.ids[st.good - 1]);
    if (!back) return this.abort(t);
    const k = minJerk((t - st.t0) / 0.2);
    this.moveTo({ x: st.from.x + (back.x - st.from.x) * k, y: st.from.y + (back.y - st.from.y) * k }, t);
  }

  private hold(t: number, st: Extract<State, { k: 'hold' }>): void {
    const s = this.session;
    if (!s.selecting) return this.abort(t);
    if (this.finale.active) {
      // The point is the last second. Only let go a moment early to save the heat when that's still in the final stretch.
      const keepHeat = s.comboLevel >= 2 && s.comboTimer > 0 && s.comboTimer < 0.28 && s.timeLeft < 2.4;
      if (s.timeLeft > this.finale.releaseLeft && !keepHeat && s.timeLeft > 0.3) return;
    } else if (t < st.until) return;
    this.letGo(t);
  }

  /** Release the button (serves whatever is selected) and follow through a little. */
  private letGo(t: number): void {
    const sel = this.session.selection;
    let dir = { x: 0, y: 0 };
    if (sel.length >= 2) {
      const a = sel[sel.length - 2], b = sel[sel.length - 1];
      const L = Math.hypot(b.rx - a.rx, b.ry - a.ry) || 1;
      dir = { x: (b.rx - a.rx) / L, y: (b.ry - a.ry) / L };
    }
    this.input.release();
    this.cursor.down = false;
    this.avoid.clear();
    if (this.finale.active) {
      this.finale.done = true;
      this.finale.active = false;
    }
    this.st = { k: 'follow', t0: t, from: { x: this.cursor.x, y: this.cursor.y }, dir };
  }

  private follow(t: number, st: Extract<State, { k: 'follow' }>): void {
    const k = minJerk((t - st.t0) / 0.16);
    this.moveTo({ x: st.from.x + st.dir.x * 2.2 * k, y: st.from.y + st.dir.y * 2.2 * k }, t);
    if (k >= 1) this.startThink(t, false);
  }

  private abort(t: number): void {
    this.stats.aborts++;
    if (this.input.pressed) this.letGo(t);
    else this.startThink(t, true);
  }

  // ---------- Cursor ----------

  private moveTo(p: Pt, t: number): void {
    this.cursor.x = p.x;
    this.cursor.y = p.y;
    if (this.input.pressed) this.input.move([p], t * 1000);
  }

  private wanderPoint(from: Pt): Pt {
    const a = this.rng.next() * Math.PI * 2, r = 4 + this.rng.next() * 8;
    let x = from.x + Math.cos(a) * r, y = from.y + Math.sin(a) * r;
    const d = Math.hypot(x, y);
    if (d > 100) {
      x *= 100 / d;
      y *= 100 / d;
    }
    return { x, y };
  }

  /** Gentle idle movement around `home`. */
  private drift(t: number, home: Pt): void {
    const w = this.wander;
    if (!w || t >= w.t0 + w.T) {
      const from = { x: this.cursor.x, y: this.cursor.y };
      const pull = dist(from, home) > 14 ? 0.6 : 0;
      const base = { x: from.x + (home.x - from.x) * pull, y: from.y + (home.y - from.y) * pull };
      this.wander = { t0: t, T: 0.7 + this.rng.next() * 0.8, from, to: this.wanderPoint(base) };
      return;
    }
    const k = minJerk((t - w.t0) / w.T);
    this.moveTo({ x: w.from.x + (w.to.x - w.from.x) * k, y: w.from.y + (w.to.y - w.from.y) * k }, t);
  }
}

function addCounts(a: Uint8Array | null, b: Uint8Array | null): Uint8Array | null {
  if (!a || !b) return a ?? b;
  const out = new Uint8Array(26);
  for (let k = 0; k < 26; k++) out[k] = a[k] + b[k];
  return out;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
