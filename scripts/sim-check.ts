// Headless verification of the soup physics and core rules.
// Run: npm run simcheck
import { readFileSync } from 'node:fs';
import { Dictionary } from '../src/game/dictionary';
import { dailySeed } from '../src/game/daily';
import { GameSession } from '../src/game/session';
import { CONTAIN_RADIUS, GAME_SECONDS, LETTER_RADIUS, PHASES, scoreWord } from '../src/game/rules';
import { isVowel } from '../src/game/letters';

const dict = Dictionary.parse(readFileSync(new URL('../public/data/words-v1.txt', import.meta.url), 'utf8'));
const FRAME = 1 / 60;
let failures = 0;
const check = (ok: boolean, label: string, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};

function overlapStats(s: GameSession) {
  const b = s.world.bodies;
  let maxPen = 0, visible = 0;
  const overlapping: string[] = [];
  for (let i = 0; i < b.length; i++)
    for (let j = i + 1; j < b.length; j++) {
      const pen = b[i].r + b[j].r - Math.hypot(b[i].x - b[j].x, b[i].y - b[j].y);
      if (pen > maxPen) maxPen = pen;
      if (pen > 0.5) {
        visible++;
        overlapping.push(`${b[i].id}-${b[j].id}`);
      }
    }
  return { maxPen, visible, overlapping };
}

function run(seedKey: string, opts: { slowmoAt?: number; wordAt?: number } = {}) {
  const s = new GameSession({ mode: 'daily', seed: dailySeed(seedKey), dict });
  s.start();
  const phaseSpeed = PHASES.map(() => ({ sum: 0, n: 0 }));
  let worstPen = 0, worstVisible = 0, containViolations = 0, maxAngle = 0;
  let edgeSamples = 0, centreSamples = 0, samples = 0;
  const persist = new Map<string, number>();
  let longestOverlap = 0;
  let slowmo: { real: number; sim: number } | null = null;
  let wordResult: { word: string; removed: number; respawnedAfter3s: number; spawnOverlap: number } | null = null;
  let contactsStarted = 0;
  let prevTouching = new Set<string>();

  while (s.status === 'playing') {
    const t = s.elapsed;
    if (opts.slowmoAt !== undefined && !slowmo && t >= opts.slowmoAt) {
      const b0 = s.world.bodies[0];
      s.begin(b0);
      const sim0 = s.world.time;
      for (let k = 0; k < 120; k++) s.update(FRAME); // 2 real seconds
      slowmo = { real: 2, sim: s.world.time - sim0 };
      s.cancel();
    }
    if (opts.wordAt !== undefined && !wordResult && t >= opts.wordAt) {
      // Spell the starter word from letters in the bowl.
      const word = s.setup.starter;
      const used = new Set<number>();
      for (const ch of word) {
        const b = s.world.bodies.find((x) => x.ch === ch && !used.has(x.id))!;
        used.add(b.id);
        if (s.selection.length === 0) s.begin(b);
        else s.extend(b);
      }
      const before = s.world.bodies.length;
      const scoreBefore = s.score;
      s.submit();
      const removed = before - s.world.bodies.length;
      let spawnOverlap = 0;
      const off = s.on((e) => {
        if (e.type !== 'spawn') return;
        for (const o of s.world.bodies) {
          if (o === e.body) continue;
          const pen = o.r + e.body.r - Math.hypot(o.x - e.body.x, o.y - e.body.y);
          if (pen > spawnOverlap) spawnOverlap = pen;
        }
      });
      for (let k = 0; k < 180; k++) s.update(FRAME);
      off();
      wordResult = { word: `${word} (+${s.score - scoreBefore})`, removed, respawnedAfter3s: s.world.bodies.length - (before - removed), spawnOverlap };
    }

    s.update(FRAME);
    if (s.status !== 'playing') break;

    const st = overlapStats(s);
    worstPen = Math.max(worstPen, st.maxPen);
    worstVisible = Math.max(worstVisible, st.visible);
    const now = new Set(st.overlapping);
    for (const k of now) {
      const n = (persist.get(k) ?? 0) + 1;
      persist.set(k, n);
      longestOverlap = Math.max(longestOverlap, n);
    }
    for (const k of [...persist.keys()]) if (!now.has(k)) persist.delete(k);

    const touching = new Set<string>();
    const bodies = s.world.bodies;
    for (let i = 0; i < bodies.length; i++)
      for (let j = i + 1; j < bodies.length; j++)
        if (Math.hypot(bodies[i].x - bodies[j].x, bodies[i].y - bodies[j].y) < bodies[i].r + bodies[j].r + 0.05)
          touching.add(`${bodies[i].id}-${bodies[j].id}`);
    for (const k of touching) if (!prevTouching.has(k)) contactsStarted++;
    prevTouching = touching;

    for (const b of bodies) {
      const d = Math.hypot(b.x, b.y);
      if (d > CONTAIN_RADIUS - b.r + 0.01) containViolations++;
      maxAngle = Math.max(maxAngle, Math.abs(b.a));
      const sN = d / (CONTAIN_RADIUS - LETTER_RADIUS);
      samples++;
      if (sN > 0.9) edgeSamples++;
      if (sN < 0.3) centreSamples++;
      const p = phaseSpeed[s.phase];
      p.sum += Math.hypot(b.vx, b.vy);
      p.n++;
    }
  }
  const hash = s.world.bodies.map((b) => `${b.id}:${b.ch}:${b.x.toFixed(6)},${b.y.toFixed(6)}`).join('|');
  return {
    s, hash, worstPen, worstVisible, longestOverlap, containViolations, maxAngle, slowmo, wordResult,
    speeds: phaseSpeed.map((p) => p.sum / Math.max(1, p.n)),
    edgeFrac: edgeSamples / samples, centreFrac: centreSamples / samples,
    contactsPerSec: contactsStarted / GAME_SECONDS,
  };
}

const key = '2026-11-29';
const a = run(key, { slowmoAt: 10, wordAt: 20 });
const b = run(key, { slowmoAt: 10, wordAt: 20 });
const s = a.s;

const letters = s.setup.letters.map((l) => l.ch);
const vowelShare = letters.filter(isVowel).length / letters.length;
const coverage = (letters.length * LETTER_RADIUS ** 2) / CONTAIN_RADIUS ** 2;
console.log(`bowl ${key}: ${letters.length} letters, starter word "${s.setup.starter}"`);
console.log(`letters: ${[...letters].sort().join('')}`);

check(letters.length === 70, 'letter count is 70');
check(vowelShare >= 0.38 && vowelShare <= 0.42, 'vowel share 38–42%', `${(vowelShare * 100).toFixed(1)}%`);
check(coverage >= 0.35 && coverage <= 0.45, 'letter footprint coverage 35–45%', `${(coverage * 100).toFixed(1)}%`);
check(letters.filter((c) => 'QZXJ'.includes(c)).length <= 2, 'at most 2 of Q/Z/X/J');
check(a.containViolations === 0, 'bowl containment', `${a.containViolations} violations`);
check(a.worstPen < 1.5, 'worst instantaneous overlap < 1.5px', `${a.worstPen.toFixed(2)}px`);
check(a.longestOverlap < 30, 'no persistent overlap (>0.5px for 0.5s)', `longest ${a.longestOverlap} frames`);
check(a.maxAngle <= 0.6 + 1e-9, 'letters stay readable (|angle| ≤ 0.6 rad)', `max ${a.maxAngle.toFixed(2)}`);
check(a.speeds[1] > a.speeds[0] && a.speeds[2] > a.speeds[1], 'phases speed up (SIMMER < BOIL < ROLLING)', a.speeds.map((v) => v.toFixed(2) + 'px/s').join(' / '));
check(a.edgeFrac < 0.3, 'letters not piled at the rim', `${(a.edgeFrac * 100).toFixed(1)}% in outer band (area share 19%)`);
check(a.centreFrac < 0.2, 'letters not piled at the centre', `${(a.centreFrac * 100).toFixed(1)}% in inner band (area share 9%)`);
check(a.contactsPerSec > 1, 'letters collide', `${a.contactsPerSec.toFixed(1)} new contacts/s`);
check(!!a.slowmo && Math.abs(a.slowmo.sim - 0.2) < 0.02, 'slow motion: 2s real → 0.2s sim', a.slowmo ? `${a.slowmo.sim.toFixed(3)}s sim` : '');
check(Math.abs(s.elapsed - GAME_SECONDS) < 0.05, 'game clock runs at real time through slow motion', `${s.elapsed.toFixed(2)}s`);
check(!!a.wordResult && a.wordResult.removed === s.setup.starter.length, 'valid word removes its letters', a.wordResult?.word);
check(!!a.wordResult && a.wordResult.respawnedAfter3s === a.wordResult.removed, 'replacements spawn', `${a.wordResult?.respawnedAfter3s}/${a.wordResult?.removed}`);
check(!!a.wordResult && a.wordResult.spawnOverlap <= 0, 'replacements never spawn inside another letter', `${a.wordResult?.spawnOverlap.toFixed(2)}px`);
check(s.score === scoreWord(s.setup.starter, s.found[0].tier, 1).total, 'the starter word scores like any other word', `score ${s.score}`);
check(a.hash === b.hash, 'deterministic: same seed + inputs → identical bowl');

const other = run('2026-11-30');
check(other.hash !== a.hash && other.s.setup.starter !== '', 'different day → different bowl', `starter word "${other.s.setup.starter}"`);

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
