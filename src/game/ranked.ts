import { SelectionInput, type Pt } from './input';
import { GAME_SECONDS, RULES_VERSION } from './rules';
import { GameSession } from './session';
import { NO_UPGRADES, type Upgrades } from './upgrades';
import type { Dictionary } from './dictionary';

/**
 * 2: deterministic simulation math (dmath), thinned pointer samples, same-tick gestures cancelled.
 * 3: kitchen upgrades (longer bowls, slower soup, longer streaks) on bowls after the Daily.
 * 4: golden letters replace longer bowls; gentler streak and stronger slow-soup steps.
 * 5: upgrades without a top level; every golden letter in a word counts; salt adds points to every word; heat past ×3; order words and Double Points.
 * 6: no Golden Word bonus. RULES_VERSION stays: the rules are the same.
 */
export const REPLAY_VERSION = 6;
export const RANKED_VERSION = RULES_VERSION * 1000 + REPLAY_VERSION;
const RATE = 60;
const COORDINATE_SCALE = 100;
const COORDINATE_LIMIT = 256 * COORDINATE_SCALE;
const MAX_EVENTS = 40_000;
const MAX_TRAVEL = 80_000 * COORDINATE_SCALE;
/**
 * A drag sample is kept once it is this far (in recorded units, 0.35 art px) from the last kept one.
 * High-polling mice deliver ~1000 coalesced samples per second, which used to exhaust MAX_EVENTS and
 * silently unrank the run. Stays under input.ts's 0.4 px "still moving" test, so resting-to-undo is unchanged.
 */
const MIN_STEP_SQUARED = 35 * 35;

// World coordinates in hundredths of an art pixel, ordered by fixed game tick.
export type ReplayEvent = [tick: number, type: 0 | 1 | 2, x: number, y: number]
  | [tick: number, type: 3 | 4];

export class RankedInput {
  readonly input: SelectionInput;
  readonly events: ReplayEvent[] = [];
  tick = 0;
  overflow = false;
  /** The tick a bowl ends on. */
  readonly lastTick: number;
  private remainder = 0;
  private pressTick = -1;
  private lastX = 0;
  private lastY = 0;

  constructor(readonly session: GameSession, private readonly record = true) {
    this.lastTick = session.duration * RATE;
    this.input = new SelectionInput(session);
    session.syncRenderPose();
  }

  advance(dt: number): void {
    if (this.session.paused || this.session.status !== 'playing') return;
    this.remainder += dt * RATE;
    while (this.remainder >= 1 && this.tick < this.lastTick && this.session.status === 'playing') {
      this.remainder -= 1;
      this.step();
    }
  }

  step(): void {
    this.input.tick(this.tick * 1000 / RATE);
    this.tick++;
    this.session.update(this.tick === this.lastTick ? this.session.duration - this.session.elapsed : 1 / RATE);
    this.session.syncRenderPose();
  }

  private remember(event: ReplayEvent): void {
    if (!this.record) return;
    if (this.events.length >= MAX_EVENTS) this.overflow = true;
    else this.events.push(event);
  }

  private point(type: 0 | 1 | 2, p: Pt): [number, 0 | 1 | 2, number, number] {
    const quantize = (value: number) => Math.max(-COORDINATE_LIMIT, Math.min(COORDINATE_LIMIT, Math.round(value * COORDINATE_SCALE)));
    return [this.tick, type, quantize(p.x), quantize(p.y)];
  }

  press(p: Pt, touch: boolean): boolean {
    const event = this.point(touch ? 1 : 0, p);
    if (!this.input.press(toPoint(event), touch, this.tick * 1000 / RATE)) return false;
    this.remember(event);
    this.pressTick = this.tick;
    [, , this.lastX, this.lastY] = event;
    return true;
  }

  move(points: Pt[]): void {
    if (!this.input.pressed || !this.session.canSelect()) return;
    const events: [number, 0 | 1 | 2, number, number][] = [];
    for (const p of points) {
      const event = this.point(2, p);
      const dx = event[2] - this.lastX, dy = event[3] - this.lastY;
      // Only kept samples reach the game, so the live bowl and the server replay see the same path.
      if (this.record && dx * dx + dy * dy < MIN_STEP_SQUARED) continue;
      [, , this.lastX, this.lastY] = event;
      events.push(event);
    }
    if (!events.length) return;
    for (const event of events) this.remember(event);
    this.input.move(events.map(toPoint), this.tick * 1000 / RATE);
  }

  release(): void {
    // A word begun and served within one tick has no elapsed time, and the verifier rejects the whole run
    // for it. Void just that gesture, the same way here and in the replay.
    if (this.input.pressed && this.pressTick === this.tick) { this.cancel(); return; }
    if (this.input.pressed && this.session.canSelect()) this.remember([this.tick, 3]);
    this.input.release();
  }

  cancel(): void {
    if (this.input.pressed && this.session.canSelect()) this.remember([this.tick, 4]);
    this.input.cancel();
  }
}

function toPoint(event: [number, 0 | 1 | 2, number, number]): Pt {
  return { x: event[2] / COORDINATE_SCALE, y: event[3] / COORDINATE_SCALE };
}

export class InvalidReplay extends Error {}

/** Checks the shape of a replay of a bowl of this many seconds. */
export function validateReplay(raw: unknown, seconds = GAME_SECONDS): ReplayEvent[] {
  if (!Array.isArray(raw) || raw.length > MAX_EVENTS) throw new InvalidReplay('Invalid replay length.');
  let previous = 0;
  let travel = 0;
  let active = false;
  let x = 0, y = 0;
  for (const event of raw) {
    if (!Array.isArray(event) || !event.every(Number.isSafeInteger)) throw new InvalidReplay('Invalid input event.');
    const [tick, type, nextX, nextY] = event;
    if (tick < previous || tick >= seconds * RATE || type < 0 || type > 4 || event.length !== (type <= 2 ? 4 : 2)) {
      throw new InvalidReplay('Invalid input order.');
    }
    previous = tick;
    if (type <= 2 && (Math.abs(nextX) > COORDINATE_LIMIT || Math.abs(nextY) > COORDINATE_LIMIT)) {
      throw new InvalidReplay('Input outside the board.');
    }
    if (type === 2) {
      if (!active) throw new InvalidReplay('Move without a press.');
      travel += Math.abs(nextX - x) + Math.abs(nextY - y);
      if (travel > MAX_TRAVEL) throw new InvalidReplay('Replay exceeds the pointer travel budget.');
    } else {
      if ((type <= 1) === active) throw new InvalidReplay('Unexpected gesture transition.');
      active = type <= 1;
    }
    x = nextX;
    y = nextY;
  }
  return raw;
}

export function replayRanked(seed: number, dict: Dictionary, events: ReplayEvent[], upgrades: Upgrades = NO_UPGRADES, orders = false, speedrun = false) {
  const session = new GameSession({ mode: 'play', seed, dict, upgrades, orders, speedrun });
  const replay = new RankedInput(session, false);
  session.start();
  let index = 0;
  let sameTickWords = 0;
  const off = session.on((event) => {
    if (event.type !== 'word') return;
    const submit = session.log.at(-1);
    const begin = session.log.at(-2);
    if (submit?.t === begin?.t) sameTickWords++;
  });
  while (replay.tick < replay.lastTick && session.status === 'playing') {
    while (index < events.length && events[index][0] === replay.tick) {
      const event = events[index++];
      if (event[1] === 0 || event[1] === 1) {
        if (!replay.press(toPoint(event), event[1] === 1)) throw new InvalidReplay('Press did not hit a tile.');
      } else if (event[1] === 2) {
        replay.move([toPoint(event)]);
      } else if (event[1] === 3) replay.release();
      else replay.cancel();
    }
    replay.step();
  }
  off();
  if (session.status !== 'over' || index < events.length) throw new InvalidReplay('The run did not finish.');
  if (speedrun && session.world.bodies.length) throw new InvalidReplay('The bowl was not emptied.');
  if (sameTickWords > 0) throw new InvalidReplay('A scored gesture had no elapsed time.');
  return session.summary();
}
