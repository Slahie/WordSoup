import { dhypot } from './dmath';
import type { Dictionary } from './dictionary';
import { createBowl, goldLetterIndexes, type BowlSetup } from './letters';
import { World, type Body } from './physics';
import { stream } from './rng';
import { NO_UPGRADES, comboWindow, flowScale, type Upgrades } from './upgrades';
import {
  COMBO_MULTIPLIERS, GAME_SECONDS, LETTER_RADIUS, MIN_WORD_LENGTH, PHYSICS,
  RULES_VERSION, SLOWMO_RELEASE_SECONDS, SLOWMO_SCALE, basePoints, comboMultiplier, letterBonus,
  motionAt, phaseIndexAt, scoreWord, type WordScore,
} from './rules';

/** 'studio' = automated Soup Studio play: timed like practice, never recorded as player progress. */
export type SessionMode = 'daily' | 'practice' | 'attract' | 'studio';
export type SessionStatus = 'ready' | 'playing' | 'over';
export type WordStatus = 'none' | 'short' | 'invalid' | 'duplicate' | 'valid';

export interface FoundWord {
  word: string;
  points: number;
  tier: number;
  comboLevel: number;
  golden: boolean;
  t: number;
}

export interface SessionOptions {
  mode: SessionMode;
  seed: number;
  dict: Dictionary | null;
  /** Kitchen upgrades for this bowl. The Daily Bowl, 1v1 and attract bowls never have any. */
  upgrades?: Upgrades;
}

export type SessionEvent =
  | { type: 'begin'; body: Body }
  | { type: 'select'; index: number; body: Body }
  | { type: 'deselect'; index: number }
  | { type: 'word'; found: FoundWord; score: WordScore; removed: Body[]; comboLevel: number; comboUp: boolean }
  | { type: 'reject'; reason: 'invalid' | 'duplicate' | 'short'; word: string; comboLost: boolean }
  | { type: 'cancel' }
  | { type: 'combo-expired' }
  | { type: 'phase'; index: number }
  | { type: 'spawn'; body: Body }
  | { type: 'end' };

/** Input log for server-side replay of ranked runs: step indices pin every event to the fixed timestep. */
export interface LogEntry {
  k: 'begin' | 'submit' | 'cancel';
  t: number; // real seconds since start
  step: number; // physics step count when it happened
  ids?: number[];
  word?: string;
}

export interface RunSummary {
  rulesVersion: number;
  score: number;
  words: FoundWord[];
  longest: string;
  rarest: { word: string; tier: number } | null;
  maxComboLevel: number;
  maxCombo: number;
  golden: string;
  goldenFound: boolean;
  startingLettersUsed: number;
  /** Played by the Soup Studio bot. Never counts as player progress or a ranked result. */
  automated?: true;
}

const MAX_STEPS_PER_FRAME = 8;

export class GameSession {
  readonly mode: SessionMode;
  readonly world: World;
  readonly setup: BowlSetup;
  readonly timed: boolean;
  readonly upgrades: Upgrades;
  /** Length of a bowl in seconds. */
  readonly duration = GAME_SECONDS;
  /** Seconds a hot streak waits for the next word. */
  readonly comboWindow: number;
  private readonly flowScale: number;
  status: SessionStatus = 'ready';
  paused = false;

  elapsed = 0; // real-time game clock: never slowed
  timeScale = 1; // world time multiplier
  private releaseLeft = 0;
  private acc = 0;

  selection: Body[] = [];
  selecting = false;

  score = 0;
  found: FoundWord[] = [];
  private foundSet = new Set<string>();
  comboLevel = 0;
  comboTimer = 0;
  maxComboLevel = 0;
  goldenFound = false;
  phase = 0;
  log: LogEntry[] = [];

  private dict: Dictionary | null;
  private replIndex = 0;
  private pendingSpawns: number[] = []; // sim times at which a replacement is due
  private spawnRng;
  private startingIds = new Set<number>();
  private listeners = new Set<(e: SessionEvent) => void>();

  constructor(opts: SessionOptions) {
    this.mode = opts.mode;
    this.dict = opts.dict;
    this.timed = opts.mode !== 'attract';
    this.upgrades = opts.upgrades ?? NO_UPGRADES;
    this.comboWindow = comboWindow(this.upgrades);
    this.flowScale = flowScale(this.upgrades);
    this.setup = createBowl(opts.seed, opts.dict && opts.mode !== 'attract' ? opts.dict.goldenCandidates : null);
    this.world = new World(stream(opts.seed, 'flow').next() * 2 ** 31);
    this.spawnRng = stream(opts.seed, 'spawn');
    for (const l of this.setup.letters) {
      const b = this.world.addBody(l.ch, l.x, l.y, l.vx, l.vy, l.a, LETTER_RADIUS, l.shape);
      b.born = -10; // already surfaced
      this.startingIds.add(b.id);
    }
    for (const i of goldLetterIndexes(opts.seed, this.setup.letters, this.upgrades.golden)) this.world.bodies[i].gold = true;
    if (opts.mode === 'attract') this.status = 'playing';
  }

  on(fn: (e: SessionEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(e: SessionEvent) {
    for (const fn of this.listeners) fn(e);
  }

  get timeLeft(): number {
    return Math.max(0, this.duration - this.elapsed);
  }
  /** Interpolation factor between the previous and current physics step. */
  get alpha(): number {
    return this.acc / PHYSICS.dt;
  }

  /** Interpolated pose = what the player sees (also used for picking). Call once per rendered frame. */
  syncRenderPose(): void {
    const alpha = Math.min(1, this.alpha);
    for (const b of this.world.bodies) {
      b.rx = b.px + (b.x - b.px) * alpha;
      b.ry = b.py + (b.y - b.py) * alpha;
      b.ra = b.pa + (b.a - b.pa) * alpha;
    }
  }

  start(): void {
    if (this.status === 'ready') this.status = 'playing';
  }

  setPaused(p: boolean): void {
    if (p && this.selecting) this.cancel();
    this.paused = p;
  }

  update(realDt: number): void {
    if (this.paused || this.status === 'ready') return;
    const playing = this.status === 'playing';

    if (playing && this.timed) {
      this.elapsed += realDt;
      if (this.comboTimer > 0) {
        this.comboTimer -= realDt;
        if (this.comboTimer <= 0) {
          this.comboTimer = 0;
          this.comboLevel = 0;
          this.emit({ type: 'combo-expired' });
        }
      }
      const ph = phaseIndexAt(this.elapsed);
      if (ph !== this.phase) {
        this.phase = ph;
        this.emit({ type: 'phase', index: ph });
      }
      if (this.elapsed >= this.duration) {
        this.end();
        return;
      }
    }
    this.world.flow.motion = this.timed ? motionAt(this.elapsed) * this.flowScale : 1;

    // World clock: exactly 10% while selecting, eased back to 100% on release.
    if (this.selecting) {
      this.timeScale = SLOWMO_SCALE;
    } else if (this.releaseLeft > 0) {
      this.releaseLeft = Math.max(0, this.releaseLeft - realDt);
      const k = 1 - this.releaseLeft / SLOWMO_RELEASE_SECONDS;
      this.timeScale = SLOWMO_SCALE + (1 - SLOWMO_SCALE) * (1 - (1 - k) * (1 - k));
    } else {
      this.timeScale = 1;
    }

    this.acc += realDt * this.timeScale;
    let steps = 0;
    while (this.acc >= PHYSICS.dt && steps < MAX_STEPS_PER_FRAME) {
      this.world.step(PHYSICS.dt);
      this.afterStep();
      this.acc -= PHYSICS.dt;
      steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) this.acc = Math.min(this.acc, PHYSICS.dt * 0.999);
  }

  private afterStep(): void {
    while (this.pendingSpawns.length && this.pendingSpawns[0] <= this.world.time) {
      const spot = this.world.findOpenSpot(this.spawnRng, LETTER_RADIUS);
      if (!spot) break; // try again next step; never spawn inside another letter
      this.pendingSpawns.shift();
      const ch = this.setup.replacements[this.replIndex++ % this.setup.replacements.length];
      const flow = new Float64Array(3);
      this.world.sampleFlow(spot.x, spot.y, flow);
      const d = dhypot(spot.x, spot.y) || 1;
      // Blend into the current, drifting slightly inward from the rim.
      const vx = flow[0] - (spot.x / d) * 1.5;
      const vy = flow[1] - (spot.y / d) * 1.5;
      const b = this.world.addBody(ch, spot.x, spot.y, vx, vy, this.spawnRng.range(-0.2, 0.2), LETTER_RADIUS, this.spawnRng.range(0, 6.28));
      this.emit({ type: 'spawn', body: b });
    }
  }

  private end(): void {
    if (this.selecting) this.cancel();
    this.status = 'over';
    this.timeScale = 1;
    this.emit({ type: 'end' });
  }

  /** Stop a run early (quit to menu). */
  abandon(): void {
    if (this.selecting) this.cancel();
    this.status = 'over';
  }

  // ---------- Selection ----------

  canSelect(): boolean {
    return this.status === 'playing' && this.timed && !this.paused;
  }

  begin(body: Body): boolean {
    if (!this.canSelect() || this.selecting) return false;
    this.selecting = true;
    this.selection = [body];
    this.timeScale = SLOWMO_SCALE; // immediate
    this.log.push({ k: 'begin', t: this.elapsed, step: this.world.stepCount });
    this.emit({ type: 'begin', body });
    this.emit({ type: 'select', index: 0, body });
    return true;
  }

  extend(body: Body): boolean {
    if (!this.selecting || this.selection.includes(body)) return false;
    this.selection.push(body);
    this.emit({ type: 'select', index: this.selection.length - 1, body });
    return true;
  }

  backtrack(): boolean {
    if (!this.selecting || this.selection.length < 2) return false;
    this.selection.pop();
    this.emit({ type: 'deselect', index: this.selection.length });
    return true;
  }

  get currentWord(): string {
    return this.selection.map((b) => b.ch).join('');
  }

  wordStatus(): WordStatus {
    const w = this.currentWord;
    if (!w) return 'none';
    if (w.length < MIN_WORD_LENGTH) return 'short';
    if (!this.dict || !this.dict.has(w)) return 'invalid';
    if (this.foundSet.has(w.toLowerCase())) return 'duplicate';
    return 'valid';
  }

  /** Base points for the current selection (length + hard letters), before multipliers. */
  potentialBase(): number {
    const w = this.currentWord;
    return w.length >= MIN_WORD_LENGTH ? basePoints(w.length) + letterBonus(w) : 0;
  }

  /** The current selection uses a golden letter. */
  get goldSelected(): boolean {
    return this.selection.some((b) => b.gold);
  }

  /** Multiplier the next valid word would receive. */
  nextComboLevel(): number {
    return this.comboTimer > 0 ? Math.min(this.comboLevel + 1, COMBO_MULTIPLIERS.length) : 1;
  }

  submit(): void {
    if (!this.selecting) return;
    const word = this.currentWord;
    const lower = word.toLowerCase();
    const ids = this.selection.map((b) => b.id);
    this.log.push({ k: 'submit', t: this.elapsed, step: this.world.stepCount, ids, word });
    const status = this.wordStatus();

    if (status === 'short') {
      this.endSelection();
      if (word.length >= 2) this.emit({ type: 'reject', reason: 'short', word, comboLost: false });
      else this.emit({ type: 'cancel' });
      return;
    }
    if (status === 'invalid' || status === 'duplicate') {
      const comboLost = this.comboLevel > 0;
      this.comboLevel = 0;
      this.comboTimer = 0;
      this.endSelection();
      this.emit({ type: 'reject', reason: status, word, comboLost });
      return;
    }

    const tier = this.dict!.tier(lower);
    const level = this.nextComboLevel();
    const golden = !this.goldenFound && !!this.setup.golden && word === this.setup.golden;
    const score = scoreWord(lower, tier, level, golden, this.goldSelected);
    const comboUp = level > 1;
    this.score += score.total;
    this.comboLevel = level;
    this.comboTimer = this.comboWindow;
    this.maxComboLevel = Math.max(this.maxComboLevel, level);
    if (golden) this.goldenFound = true;
    const found: FoundWord = { word: lower, points: score.total, tier, comboLevel: level, golden, t: this.elapsed };
    this.found.push(found);
    this.foundSet.add(lower);

    const removed = this.world.removeIds(new Set(ids));
    for (const b of removed) {
      this.startingIds.delete(b.id);
      this.world.impulse(b.x, b.y, 20, 6);
    }
    const base = this.world.time + 0.35;
    removed.forEach((_, i) => this.pendingSpawns.push(base + i * 0.16));
    this.endSelection();
    this.emit({ type: 'word', found, score, removed, comboLevel: level, comboUp });
  }

  cancel(): void {
    if (!this.selecting) return;
    this.log.push({ k: 'cancel', t: this.elapsed, step: this.world.stepCount });
    this.endSelection();
    this.emit({ type: 'cancel' });
  }

  private endSelection(): void {
    this.selecting = false;
    this.selection = [];
    this.releaseLeft = SLOWMO_RELEASE_SECONDS;
  }

  summary(): RunSummary {
    let longest = '';
    let rarest: { word: string; tier: number } | null = null;
    for (const f of this.found) {
      if (f.word.length > longest.length) longest = f.word;
      if (!rarest || f.tier > rarest.tier || (f.tier === rarest.tier && f.word.length > rarest.word.length)) {
        rarest = { word: f.word, tier: f.tier };
      }
    }
    return {
      rulesVersion: RULES_VERSION,
      score: this.score,
      words: [...this.found],
      longest,
      rarest,
      maxComboLevel: this.maxComboLevel,
      maxCombo: comboMultiplier(this.maxComboLevel),
      golden: this.setup.golden,
      goldenFound: this.goldenFound,
      startingLettersUsed: this.setup.letters.length - this.startingIds.size,
      ...(this.mode === 'studio' ? { automated: true as const } : {}),
    };
  }
}
