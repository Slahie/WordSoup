import type { Dictionary } from '../../game/dictionary';
import type { Lexicon } from '../bot/lexicon';
import type { BotConfig } from '../bot/profile';
import { joinRounds, simulateRound, type RoundRecord, type RoundSpec } from '../sim';
import type { ShortKind } from './kinds';

/** Noob vs Pro vs Inhuman: the two players before the Inhuman one, whose seed they share. */
const RIVALS: Omit<BotConfig, 'seed'>[] = [
  { personality: 'normal', skill: 'casual', job: 'quiet' },
  { personality: 'multiplier', skill: 'skilled', job: 'quiet' },
];

/** Plays what a session video of this type is cut from: one round, or the same bowl once per player. */
export async function playFor(kind: ShortKind, dict: Dictionary, lex: Lexicon, spec: RoundSpec, opts: Parameters<typeof simulateRound>[3] = {}): Promise<RoundRecord> {
  if (kind !== 'versus') return simulateRound(dict, lex, spec, opts);
  const rounds: RoundRecord[] = [];
  for (const bot of [...RIVALS.map((r) => ({ ...r, seed: spec.bot.seed })), spec.bot]) rounds.push(await simulateRound(dict, lex, { seed: spec.seed, bot }, opts));
  return joinRounds(rounds);
}
