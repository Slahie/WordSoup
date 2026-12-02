/**
 * Live 1v1 protocol check against a hosted Supabase Realtime service.
 * Usage: npm run versuscheck -- [staging|production]
 * Uses only the publishable key: no accounts are created and nothing is written to the database.
 */
import { createClient } from '@supabase/supabase-js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Match, findRandomMatch, newCode, type MatchEvent, type MatchDeps } from '../src/online/match';

const target = process.argv[2] ?? 'staging';
const env = parseEnv(readFileSync(`.env.deploy-${target}.local`, 'utf8'));
const url = `https://${env.SUPABASE_PROJECT_REF}.supabase.co`;
const key = env.VITE_SUPABASE_PUBLIC_KEY!;
const run = Date.now().toString(36);

const deps = (name: string): MatchDeps => ({
  client: createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }),
  me: { id: `check-${run}-${name}`, name: `Check_${name}` },
});
const next = (m: Match, type: MatchEvent['type'], ms = 8000) => new Promise<MatchEvent>((resolve, reject) => {
  const timer = setTimeout(() => { off(); reject(new Error(`timed out waiting for ${type} at ${m.me.name}`)); }, ms);
  const off = m.on((e) => { if (e.type === type) { clearTimeout(timer); off(); resolve(e); } });
});
const step = (label: string) => console.log(`  ✓ ${label}`);

console.log(`1v1 Realtime check (${target})`);

// Lobby by code.
const a = deps('host'), b = deps('guest');
const code = newCode();
const host = await Match.open(code, 'host', false, a);
const hostSeesGuest = next(host, 'opponent');
const guest = await Match.open(code, 'guest', false, b);
assert.equal(guest.opponent?.id, a.me.id);
await hostSeesGuest;
assert.equal(host.opponent?.id, b.me.id);
step(`host and guest found each other in lobby ${code}`);

const guestStart = next(guest, 'start');
const hostStart = next(host, 'start');
void host.start();
const [hs, gs] = await Promise.all([hostStart, guestStart]) as Extract<MatchEvent, { type: 'start' }>[];
assert.equal(hs.seed, gs.seed);
assert.equal(gs.round, 1);
step(`round 1 started on the same bowl (seed ${gs.seed})`);

const score = next(host, 'score');
guest.sendScore(420, 3);
assert.deepEqual(await score, { type: 'score', score: 420, words: 3 });
const final = next(guest, 'final');
host.sendFinal({ score: 900, words: 6, longest: 'noodles', maxCombo: 2, goldenFound: false });
assert.equal((await final as Extract<MatchEvent, { type: 'final' }>).result.score, 900);
step('live scores and final results exchanged');

const rematch = next(host, 'rematch');
const round2 = next(guest, 'start');
guest.requestRematch();
await rematch;
host.requestRematch();
assert.equal((await round2 as Extract<MatchEvent, { type: 'start' }>).round, 2);
step('rematch agreed and round 2 started');

// A third player can't crowd into a full lobby.
const c = deps('crowd');
await assert.rejects(Match.open(code, 'guest', false, c), (e: Error) => /two players/.test(e.message));
step('a third player is turned away from a full lobby');

const left = next(host, 'left');
guest.leave();
await left;
step('host is told when the guest leaves');
host.leave();

await assert.rejects(Match.open(newCode(), 'guest', false, deps('lost')), (e: Error) => /No open lobby/.test(e.message));
step('joining an unknown code fails cleanly');

// Random matchmaking.
const r1 = deps('rand1'), r2 = deps('rand2');
const [m1, m2] = await Promise.all([
  findRandomMatch(AbortSignal.timeout(20_000), r1),
  findRandomMatch(AbortSignal.timeout(20_000), r2),
]);
assert.equal(m1.code, m2.code);
assert.equal(m1.opponent?.id, r2.me.id);
assert.equal(m2.opponent?.id, r1.me.id);
assert.notEqual(m1.role, m2.role);
step(`random matchmaking paired two players in lobby ${m1.code}`);
m1.leave();
m2.leave();

for (const d of [a, b, c, r1, r2]) await d.client.removeAllChannels();
console.log('1v1 Realtime check passed.');
process.exit(0);
