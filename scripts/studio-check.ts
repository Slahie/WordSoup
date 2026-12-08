// Headless verification of Soup Studio's bot, replay, highlights, captions and
// integrity guards. Run: npm run studiocheck
import { readFileSync } from 'node:fs';
import { Dictionary } from '../src/game/dictionary';
import { SelectionInput } from '../src/game/input';
import { familyFriendly, Lexicon } from '../src/studio/bot/lexicon';
import { playableMessages, MESSAGES } from '../src/studio/bot/messages';
import { NORMAL_SCORE_CAP, type Personality } from '../src/studio/bot/profile';
import { captionsForClip, captionsForRound, DISCLOSURE, fullCaption } from '../src/studio/captions';
import { crc32, makeZip } from '../src/studio/gallery/zip';
import { detectMoments, planClips, roundQuality } from '../src/studio/highlights';
import { DEFAULT_WEIGHTS } from '../src/studio/scoring';
import { FPS, replayRound, roundStarts, simulateRound, type RoundRecord } from '../src/studio/sim';

// progress.ts uses localStorage: give it a tiny in-memory one.
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
} as Storage;
const { runDrive, streakDrive } = await import('../src/audio/audio');
const { bestScore, bestTime, recordBest } = await import('../src/store/progress');

const dict = Dictionary.parse(readFileSync(new URL('../public/data/words-v1.txt', import.meta.url), 'utf8'));
const lex = new Lexicon(dict);
let failures = 0;
const check = (ok: boolean, label: string, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};

{
  // The song holds its written tempo for the first 35% of a round or of a speedrun's letters, then only builds.
  const run = Array.from({ length: 71 }, (_, used) => runDrive(70 - used));
  check(run.slice(0, 25).every((d) => d === 0) && run[70] === 1 && run.every((d, i) => i < 26 || d >= run[i - 1]) && streakDrive(9, 31) === 0 && streakDrive(2, 60) === 0 && streakDrive(5, 32) > streakDrive(4, 32),
    'music: calm for the first 35%, then a streak or an emptying bowl drives it', run.filter((_, i) => i % 10 === 0).map((d) => d.toFixed(2)).join(' '));
}
check(lex.size > 100_000, 'bot lexicon indexes the game dictionary', `${lex.size} words`);
check(!familyFriendly('shit') && !familyFriendly('bullshit') && familyFriendly('noodle') && familyFriendly('grape'), 'family-friendly filter blocks profanity, keeps ordinary words');

const PERSONALITIES: Personality[] = ['viral', 'longest', 'rarest', 'score', 'multiplier', 'speed', 'clutch', 'normal'];
const records: RoundRecord[] = [];
for (const p of PERSONALITIES) {
  const spec = { seed: 424242, bot: { personality: p, skill: 'expert' as const, seed: 99 } };
  const r = await simulateRound(dict, lex, spec);
  records.push(r);
  const words = r.summary.words;
  const allValid = words.every((w) => dict.has(w.word) && familyFriendly(w.word));
  // Replay through a fresh SelectionInput from the logged pointer path only.
  const rp = replayRound(dict, r);
  while (!rp.done) rp.step();
  // Cursor kinematics (world px per frame; 1 world px = 4 screen px at 1080p).
  let maxDown = 0, maxAny = 0, jumpsAtPress = 0;
  for (let f = 1; f < r.totalFrames; f++) {
    const dx = r.cursor[f * 3] - r.cursor[(f - 1) * 3], dy = r.cursor[f * 3 + 1] - r.cursor[(f - 1) * 3 + 1];
    const d = Math.hypot(dx, dy);
    maxAny = Math.max(maxAny, d);
    if (r.cursor[f * 3 + 2] > 0 && r.cursor[(f - 1) * 3 + 2] > 0) maxDown = Math.max(maxDown, d);
    if (r.cursor[f * 3 + 2] > 0 && r.cursor[(f - 1) * 3 + 2] === 0 && d > 3) jumpsAtPress++;
  }
  check(words.length >= 5 && allValid, `${p}: plays real dictionary words`, `${words.length} words, ${r.summary.score.toLocaleString()} pts, longest ${r.summary.longest.toUpperCase()}`);
  check(r.rejects <= 2, `${p}: almost never submits an invalid word`, `${r.rejects} rejected, ${r.stats.slips} slips undone, ${r.stats.aborts} aborts`);
  check(rp.verify(), `${p}: replay from the input log reproduces the round exactly`);
  check(maxDown < 4.5 && maxAny < 12 && jumpsAtPress === 0, `${p}: smooth cursor (no teleporting)`, `max ${maxDown.toFixed(2)} px/frame dragging, ${maxAny.toFixed(2)} overall`);
  check(r.summary.automated === true, `${p}: run is flagged as automated`);
}

// Determinism: same specs → identical rounds.
const again = await simulateRound(dict, lex, records[0].spec);
check(again.hash === records[0].hash && again.summary.score === records[0].summary.score, 'same seed + bot seed → identical round');

// Personalities behave differently.
const avgLen = (r: RoundRecord) => r.summary.words.reduce((s, w) => s + w.word.length, 0) / r.summary.words.length;
const by = Object.fromEntries(PERSONALITIES.map((p, i) => [p, records[i]]));
check(avgLen(by.longest) > avgLen(by.speed) + 3, 'Longest Word plays much longer words than Speedrunner', `${avgLen(by.longest).toFixed(1)} vs ${avgLen(by.speed).toFixed(1)} letters`);
check(by.speed.summary.words.length > by.longest.summary.words.length * 2, 'Speedrunner plays many more words', `${by.speed.summary.words.length} vs ${by.longest.summary.words.length}`);
const rareShare = (r: RoundRecord) => r.summary.words.filter((w) => w.tier >= 2).length / r.summary.words.length;
check(rareShare(by.rarest) > rareShare(by.speed), 'Rarest Word favours rare vocabulary', `${(rareShare(by.rarest) * 100).toFixed(0)}% rare/legendary`);
const lastClutch = by.clutch.words[by.clutch.words.length - 1];
check(!!lastClutch && lastClutch.timeLeft < 2.5, 'Clutch Player serves a big word in the final seconds', lastClutch ? `${lastClutch.word.toUpperCase()} with ${lastClutch.timeLeft.toFixed(2)}s left` : '');

// Normal Human: everyday words, human pace, never above the cap (whatever the skill setting says).
{
  const rounds = await Promise.all([1, 2, 3, 4].map((i) => simulateRound(dict, lex, { seed: 7000 + i * 97, bot: { personality: 'normal', skill: i % 2 ? 'inhuman' : 'casual', seed: i } })));
  const words = rounds.flatMap((r) => r.summary.words);
  const everyday = words.filter((w) => lex.common[lex.index.get(w.word) ?? -1]).length / words.length;
  const maxScore = Math.max(...rounds.map((r) => r.summary.score));
  check(maxScore <= NORMAL_SCORE_CAP && rounds.every((r) => r.summary.score >= 600), `Normal Human scores like a person, never above ${NORMAL_SCORE_CAP.toLocaleString()}`,
    rounds.map((r) => r.summary.score.toLocaleString()).join(', '));
  check(everyday >= 0.8 && words.every((w) => w.word.length <= 5), 'Normal Human plays mostly everyday short words', `${(everyday * 100).toFixed(0)}% everyday, e.g. ${words.slice(0, 6).map((w) => w.word.toUpperCase()).join(' ')}`);
  check(rounds.every((r) => !r.messages?.length), 'Normal Human never spells messages, even at Inhuman');
}

// Inhuman: spells a sentence to the viewer, word after word, and it becomes a highlight with captions.
{
  check(playableMessages(lex).length === MESSAGES.length, 'every Inhuman message is made of playable words', `${MESSAGES.length} lines`);
  const rounds = await Promise.all((['viral', 'longest', 'rarest', 'score', 'multiplier', 'speed', 'clutch'] as Personality[]).map((p, i) => simulateRound(dict, lex, { seed: 2000 + i * 131, bot: { personality: p, skill: 'inhuman', seed: 11 + i } })));
  let consecutive = true, moments = 0, captioned = true;
  for (const r of rounds) {
    for (const text of r.messages ?? []) {
      const parts = text.toLowerCase().split(' ');
      if (!r.words.some((_, i) => parts.every((p, k) => r.words[i + k]?.word === p))) consecutive = false;
    }
    const ms = detectMoments(r, DEFAULT_WEIGHTS).filter((m) => m.kind === 'message');
    moments += ms.length;
    for (const m of ms) {
      const clip = planClips(r, [m], { minQuality: 0, maxClips: 1, preSeconds: 4.5, postSeconds: 2.8, minSeconds: 10, maxSeconds: 45 })[0];
      if (!clip || !captionsForClip(r, clip).some((c) => c.hook.includes('watching'))) captioned = false;
    }
    const rp = replayRound(dict, r);
    while (!rp.done) rp.step();
    if (!rp.verify()) consecutive = false;
  }
  const said = rounds.map((r) => (r.messages ?? []).join(' / ') || '(none)');
  check(rounds.every((r) => (r.messages?.length ?? 0) >= 1) && consecutive, 'every Inhuman personality spells at least one sentence, word after word, and it replays exactly', said.join(' | '));
  check(rounds.every((r) => r.rejects <= 2), 'spelling sentences does not cause rejected words', rounds.map((r) => r.rejects).join(', '));
  check(moments >= rounds.length && captioned, 'each sentence becomes a highlight clip with a matching hook', `${moments} message moments`);
}

// The bot uses the real input path: a fresh SelectionInput fed the same pointer events selects the same letters.
{
  const r = records[0];
  const rp = replayRound(dict, r);
  check(rp.input instanceof SelectionInput && r.actions.some((a) => a.k === 'press') && r.actions.filter((a) => a.k === 'move').length > 100, 'bot input is a pointer path through SelectionInput', `${r.actions.length} pointer events`);
}

// Highlights and clips.
let clipsOk = true, clipCount = 0;
for (const r of records) {
  const ms = detectMoments(r, DEFAULT_WEIGHTS);
  const clips = planClips(r, ms, { minQuality: 0, maxClips: 4, preSeconds: 4.5, postSeconds: 2.8, minSeconds: 10, maxSeconds: 45 });
  clipCount += clips.length;
  for (const c of clips) {
    const len = (c.endF - c.startF) / FPS;
    if (len < 10 - 1e-6 || len > 45 + 1e-6 || c.startF < 0 || c.endF > r.totalFrames) clipsOk = false;
    for (const m of c.moments) if (m.startF < c.startF || m.endF > c.endF) clipsOk = false;
  }
  for (let a = 0; a < clips.length; a++) for (let b = a + 1; b < clips.length; b++) if (clips[a].startF < clips[b].endF && clips[b].startF < clips[a].endF) clipsOk = false;
  const q = roundQuality(ms);
  if (!(q >= 0 && q <= 100)) clipsOk = false;
}
check(clipsOk && clipCount > 0, 'clip windows: 10–45 s, contain their moments, never overlap', `${clipCount} clips planned`);

// Captions use only facts from the round, and always disclose automation.
{
  let ok = true;
  for (const r of records) {
    const words = new Set(r.summary.words.map((w) => w.word.toUpperCase()));
    const ms = detectMoments(r, DEFAULT_WEIGHTS);
    const caps = [...captionsForRound(r, ms), ...planClips(r, ms, { minQuality: 0, maxClips: 3, preSeconds: 4.5, postSeconds: 2.8, minSeconds: 10, maxSeconds: 45 }).flatMap((c) => captionsForClip(r, c))];
    for (const c of caps) {
      const caps2 = c.caption.match(/\b[A-Z]{3,}\b/g) ?? [];
      for (const w of caps2) if (!words.has(w) && !['HEAT', 'RARE', 'LEGENDARY', 'UNCOMMON'].includes(w)) ok = false;
      if (!fullCaption(c).includes(DISCLOSURE)) ok = false;
    }
  }
  check(ok, 'captions only mention words from the round and include the disclosure');
}

// Integrity: bot runs can't become player progress.
{
  const { summary } = records[0];
  const refused = !recordBest(summary, false) && !recordBest({ ...summary, time: 1000 }, true);
  check(refused && bestScore() === 0 && bestTime() === null, 'automated runs are refused by player progress (best score and time)');
}

// Recording sessions: every video type finds its moment and cuts to the right length.
{
  const { Rng } = await import('../src/game/rng');
  const { KIND_INFO, SHORT_KINDS } = await import('../src/studio/shorts/kinds');
  const { ATTEMPTS, CHALLENGE_LEAD, CHALLENGE_SECONDS, botFor, cutIsGreat, cutScore, fitSegments, isAbsurd, lengthRange, planShort } = await import('../src/studio/shorts/plan');
  const { TITLES, UNIVERSAL_TITLES, pickTitle } = await import('../src/studio/shorts/titles');
  const S = await import('../src/studio/shorts/schedule');
  const { EDIT_STYLES, SHORTEST, applyEdit, outFrame } = await import('../src/studio/shorts/edit');
  const { playFor } = await import('../src/studio/shorts/play');
  let edits = 0, editsOk = true;
  const editLog: string[] = [];
  const rng = new Rng(20261205);
  const rand = () => rng.next();
  for (const kind of SHORT_KINDS) for (const long of [false, true]) {
    const info = KIND_INFO[kind];
    const range = lengthRange(kind, long);
    const made: string[] = [];
    let ok = true;
    for (let n = 0; n < 2; n++) {
      const target = 34 + n * 20;
      let best: { rec: RoundRecord; cut: NonNullable<ReturnType<typeof planShort>> } | null = null;
      for (let i = 0; i < ATTEMPTS[kind] && !(best && cutIsGreat(best.cut)); i++) {
        const rec = await playFor(kind, dict, lex, { seed: 5000 + n * 977 + i * 31 + kind.length * 7, bot: { ...botFor(kind, rand, long), seed: 300 + n * 13 + i } });
        const cut = planShort(kind, rec, { long, target });
        if (cut && (!best || cutScore(cut) > cutScore(best.cut))) best = { rec, cut };
      }
      if (!best) {
        ok = false;
        made.push('none found');
        continue;
      }
      const { rec, cut } = best;
      const segs = fitSegments(cut.segments, 1, rec.totalFrames);
      const frames = segs.reduce((s, x) => s + x.endF - x.startF, 0);
      const dur = frames / FPS - cut.loopSeconds;
      const ordered = segs.every((s, i) => s.startF < s.endF && (i === 0 || segs[i - 1].endF < s.startF));
      if (!(dur >= range.min - 1e-6 && dur <= range.max + 1e-6) || cut.long !== long || !ordered || segs[0].startF < 0 || segs[segs.length - 1].endF > rec.totalFrames) ok = false;
      const fx = cut.fx;
      if (fx.k === 'challenge') {
        // Hands off during the viewers' countdown, and the featured word comes after it.
        const go = rec.startFrame + Math.round((CHALLENGE_LEAD + CHALLENGE_SECONDS) * FPS);
        if (rec.actions.some((a) => a.k === 'press' && a.f < go - 1) || fx.best.frame <= fx.goF || fx.goF !== go) ok = false;
      }
      if (fx.k === 'ridiculous') {
        // Every featured word is absurd, inside the cut, and has its zoom and card to itself.
        if (!fx.words.length || (!long && fx.words.length !== 1)) ok = false;
        fx.words.forEach((w, i) => {
          if (!isAbsurd(w.word) || w.zoomFrom < segs[0].startF || w.word.frame > segs[0].endF) ok = false;
          if (i > 0 && w.zoomFrom < fx.words[i - 1].word.frame + Math.round(3.3 * FPS)) ok = false;
        });
      }
      if (fx.k === 'message') {
        if (!fx.lines.length || (!long && fx.lines.length !== 1)) ok = false;
        fx.lines.forEach((l, i) => {
          const words = l.words.map((w) => w.word.toUpperCase()).join(' ');
          if (words !== l.text || l.words[0].beginFrame < segs[0].startF || l.words[l.words.length - 1].frame > segs[0].endF) ok = false;
          if (l.until <= l.words[l.words.length - 1].frame || (i > 0 && l.words[0].beginFrame < fx.lines[i - 1].until)) ok = false;
        });
      }
      const shown = (f: number) => segs.some((s) => f >= s.startF && f < s.endF);
      if (fx.k === 'versus') {
        // The same bowl three times, each score higher than the last, and every player's final word is in the video.
        const ends = (rec.rounds ?? []).map((r) => r.words[r.words.length - 1].frame);
        const at = roundStarts(rec);
        if (fx.turns[0].from > rec.words[0].beginFrame || rec.rounds?.length !== 3 || new Set(rec.rounds.map((r) => r.spec.seed)).size !== 1 || rec.rounds.some((r) => r.messages?.length)) ok = false;
        if (fx.turns.some((t, i) => t.score !== rec.rounds![i].summary.score || (i > 0 && t.score <= fx.turns[i - 1].score) || !shown(t.from) || !shown(at[i] + ends[i]))) ok = false;
      }
      if (fx.k === 'clear') {
        // Nothing refills: the words add up to every letter (or all but one), and all of them are shown.
        const used = rec.words.reduce((s, w) => s + w.word.length, 0);
        if (used + fx.left !== 70 || fx.left > 1 || rec.cues.some((c) => c.e.type === 'spawn') || !rec.words.every((w) => shown(w.beginFrame) && shown(w.frame)) || cut.loopSeconds <= 0) ok = false;
      }
      if (fx.k === 'customer') {
        for (const c of fx.customers) {
          const spare = (c.deadline - c.served.frame) / FPS;
          if (c.served.word.toUpperCase() !== c.order || !c.wrong.length || c.wrong.some((w) => w.word.toUpperCase() === c.order) || !rec.summary.orders?.includes(c.served.word)) ok = false;
          if (c.won ? spare <= 0 || spare > 0.6 : spare >= 0 || c.deadline <= c.served.beginFrame) ok = false;
        }
        if (!fx.customers.length || (long && fx.customers.length < 2)) ok = false;
      }
      if (fx.k === 'run') {
        // The real Speedrun mode, whole and in one piece: every letter served, then the final time on screen.
        const used = rec.words.reduce((s, w) => s + w.word.length, 0);
        if (used !== 70 || fx.time !== rec.summary.time || segs.length !== 1 || segs[0].startF !== 0 || segs[0].endF < rec.endFrame + 2 * FPS || rec.cues.some((c) => c.e.type === 'spawn' || (c.e.type === 'end' && c.left !== 0))) ok = false;
        const e = applyEdit(cut, rec, { seed: 1, style: EDIT_STYLES[0] });
        if (e.edit.shots.length !== 1 || e.edit.hits.length || e.segments !== cut.segments) ok = false;
      }
      if (fx.k === 'speedrun' && (cut.loopSeconds <= 0 || !cut.continuousMusic)) ok = false;
      // Every way of editing it: the right length, the featured moments whole, and cuts that can be followed.
      if (fx.k !== 'run') for (const style of EDIT_STYLES) for (const seed of [1, 2, 3]) {
        const e = applyEdit(cut, rec, { seed, style });
        const { shots, hits } = e.edit;
        const es = e.segments;
        const total = es.reduce((s, x) => s + x.endF - x.startF, 0);
        const viewAt = (o: number) => shots.filter((s) => s.at <= o).pop()!;
        const bad: string[] = [];
        if (!(e.duration >= range.min * SHORTEST - 1e-6 && e.duration <= range.max + 1e-6)) bad.push(`length ${e.duration.toFixed(2)}`);
        if (es.some((s, i) => s.startF >= s.endF || (i > 0 && es[i - 1].endF >= s.startF)) || es[0].startF < 0) bad.push('segments');
        if (shots.some((s, i) => i > 0 && (s.at - shots[i - 1].at < 16 || s.follow === shots[i - 1].follow))) bad.push('shots');
        if (shots[0].at !== 0 || shots[0].follow || viewAt(total - 1).follow || shots[shots.length - 1].at > total) bad.push('ends');
        if (!shots.some((s) => s.follow) || hits.some((h) => viewAt(h.at).follow)) bad.push('hits');
        const whole = (a: number, b: number) => es.some((s) => a >= s.startF && b <= s.endF);
        // Nobody watches the bot think: the longest stretch without a drag or a featured moment.
        const busy = [...rec.words.map((w) => [w.beginFrame, w.frame]), ...(fx.k === 'challenge' ? [[fx.countStartF, fx.goF]] : fx.k === 'message' ? fx.lines.map((l) => [l.words[0].beginFrame - 144, l.until]) : fx.k === 'ridiculous' ? fx.words.map((w) => [w.zoomFrom, w.word.frame + 201]) : fx.k === 'customer' ? fx.customers.map((c) => [c.from, c.until]) : fx.k === 'versus' ? [[fx.tallyF, Infinity]] : fx.k === 'clear' ? [[fx.last.frame, Infinity]] : [])];
        let idle = 0, longest = 0;
        for (const s of es) for (let f = s.startF; f < s.endF; f++) longest = Math.max(longest, (idle = busy.some(([a, b]) => f >= a && f <= b) ? 0 : idle + 1));
        if (longest > 2.5 * FPS && e.duration > range.min * SHORTEST + 0.1) bad.push(`idle ${(longest / FPS).toFixed(1)}s`);
        if (fx.k === 'challenge' && (!whole(fx.countStartF, fx.goF) || shots.some((s) => s.follow && s.at < outFrame(es, fx.goF)))) bad.push('countdown');
        if (fx.k === 'ridiculous' && !fx.words.every((w) => whole(w.zoomFrom, w.word.frame + 60) && hits.some((h) => h.at === outFrame(es, w.word.frame)))) bad.push('featured');
        if (fx.k === 'message' && !fx.lines.every((l) => whole(l.words[0].beginFrame, l.until))) bad.push('message');
        if (JSON.stringify(applyEdit(cut, rec, { seed, style })) !== JSON.stringify(e)) bad.push('repeat');
        if (bad.length) {
          editsOk = false;
          editLog.push(`${kind}${long ? ' long' : ''} ${style} ${seed}: ${bad.join(', ')}`);
        } else if (seed === 1 && n === 0) editLog.push(`${kind}${long ? ' long' : ''} ${style}: ${e.duration.toFixed(1)}s, ${shots.length - 1} camera cuts, ${es.length - 1} jump cuts`);
        edits++;
      }
      for (const round of rec.rounds ?? [rec]) {
        const rp = replayRound(dict, round);
        while (!rp.done) rp.step();
        if (!rp.verify()) ok = false;
      }
      made.push(`${dur.toFixed(1)}s ${cut.summary}`);
    }
    check(ok, `session video ${info.video} (${info.name}${long ? ', long cut' : ''}): found, ${range.min}–${range.max} s, replays exactly`, made.join(' | '));
  }

  check(editsOk, `${edits} edits keep their length and moments, with readable cuts`, editLog.join(' | '));

  // The session hooks leave ordinary bot play untouched.
  {
    const base = { personality: 'viral' as const, skill: 'inhuman' as const, seed: 77 };
    const a = await simulateRound(dict, lex, { seed: 31337, bot: base });
    const b = await simulateRound(dict, lex, { seed: 31337, bot: { ...base, startDelay: 0, messagePace: 1 } });
    check(a.hash === b.hash && a.actions.length === b.actions.length, 'session bot options at their defaults change nothing');
  }

  // Titles: the video type's own list or the universal one, never the current title, fresh before repeats.
  {
    let ok = true;
    for (const kind of SHORT_KINDS) {
      const allowed = new Set([...TITLES[kind], ...UNIVERSAL_TITLES]);
      const recent: string[] = [];
      let cur = pickTitle(kind, recent, undefined, rand);
      for (let i = 0; i < 40; i++) {
        const next = pickTitle(kind, recent, cur, rand);
        if (!allowed.has(next) || next === cur || recent.includes(next)) ok = false;
        recent.push(cur);
        cur = next;
      }
    }
    check(ok, 'title shuffle stays on type and avoids recent titles', `${SHORT_KINDS.map((k) => TITLES[k].length).join('/')} + ${UNIVERSAL_TITLES.length} universal`);
  }

  // Clearing the bowl and the customers work on nearly any bowl, with both endings turning up.
  {
    const ends = { cleared: 0, lonely: 0, none: 0 }, orders = { won: 0, lost: 0, noOrder: 0 };
    for (let i = 0; i < 16; i++) {
      const play = async (kind: 'clear' | 'customer') => planShort(kind, await simulateRound(dict, lex, { seed: 8100 + i * 53, bot: { ...botFor(kind, rand), seed: Math.floor(rand() * 2 ** 32) } }))?.fx;
      const c = await play('clear'), a = await play('customer');
      ends[c?.k === 'clear' ? (c.left ? 'lonely' : 'cleared') : 'none']++;
      orders[a?.k === 'customer' ? (a.customers[0].won ? 'won' : 'lost') : 'noOrder']++;
    }
    check(ends.cleared > 0 && ends.lonely > 0 && ends.none <= 5 && orders.won > 0 && orders.lost > 0 && orders.noOrder <= 5, 'Clear the Bowl and Angry Customer: most bowls work, both endings turn up', JSON.stringify({ ...ends, ...orders }));
  }

  // Schedule: five slots, types in a shuffled order, catch-up within the grace period.
  {
    let ok = true;
    // All types: more than a day's sessions, so each one appears before any comes round again.
    {
      let all = S.INITIAL_SCHEDULE;
      const kinds: string[] = [];
      for (let i = 0; i < SHORT_KINDS.length * 5; i++) {
        const d = S.drawKind(all, `2026-12-${String(5 + Math.floor(i / 5)).padStart(2, '0')}`, rand);
        all = d.state;
        kinds.push(d.kind);
      }
      for (let i = 0; i < kinds.length; i += SHORT_KINDS.length) if (new Set(kinds.slice(i, i + SHORT_KINDS.length)).size !== SHORT_KINDS.length) ok = false;
      if (kinds.some((k, i) => i > 0 && k === kinds[i - 1])) ok = false;
    }
    // A schedule saved before there were seven: new types join if all four were picked, and not otherwise.
    for (const [saved, n] of [[['challenge', 'ridiculous', 'message', 'speedrun'], SHORT_KINDS.length], [['message'], 1]] as const) {
      localStorage.setItem('wordsoup:studio:sessions:v1', JSON.stringify({ auto: true, kinds: saved }));
      const s = S.loadSchedule();
      if (s.kinds.length !== n || !s.auto) ok = false;
      S.saveSchedule(S.toggleKind(s, 'customer'));
      if (S.loadSchedule().kinds.length !== (n === 1 ? 2 : n - 1)) ok = false;
    }
    localStorage.removeItem('wordsoup:studio:sessions:v1');
    // Four types: every one, every day.
    const four = ['challenge', 'ridiculous', 'message', 'speedrun'] as const;
    let st: typeof S.INITIAL_SCHEDULE = { ...S.INITIAL_SCHEDULE, kinds: [...four] };
    const seen: string[] = [];
    for (const day of ['2026-12-05', '2026-12-06', '2026-12-07']) {
      const kinds: string[] = [];
      for (let i = 0; i < 5; i++) {
        const d = S.drawKind(st, day, rand);
        st = d.state;
        kinds.push(d.kind);
      }
      if (four.some((k) => !kinds.includes(k)) || kinds.some((k, i) => i > 0 && k === kinds[i - 1])) ok = false;
      seen.push(kinds.join(','));
    }
    const at = (h: number, m: number) => new Date(2026, 11, 5, h, m).getTime();
    ok &&= S.dueSlot(st, at(6, 59)) === null && S.dueSlot(st, at(7, 0)) === '07:00' && S.dueSlot(st, at(8, 15)) === '07:00' && S.dueSlot(st, at(8, 45)) === null;
    ok &&= S.dueSlot(st, at(10, 31)) === '10:30' && S.slotStatus(st, '2026-12-05', '07:00', at(10, 31)) === 'missed';
    const marked = S.markSlot(st, '2026-12-05', '13:00', { status: 'done', at: at(13, 2) });
    ok &&= S.dueSlot(marked, at(13, 30)) === null && S.nextSlot(marked, at(13, 30))?.slot === '16:00' && S.nextSlot(marked, at(21, 0))?.slot === '20:00' && S.nextSlot(marked, at(21, 45))?.day === '2026-12-06';
    // Picking types: only those are drawn, and the last one can't be dropped.
    let picked = S.toggleKind(S.toggleKind({ ...S.INITIAL_SCHEDULE, kinds: [...four] }, 'challenge'), 'speedrun');
    for (let i = 0; i < 12; i++) {
      const d = S.drawKind(picked, '2026-12-05', rand);
      if (!['ridiculous', 'message'].includes(d.kind) || d.kind === picked.last) ok = false;
      picked = d.state;
    }
    const one = S.toggleKind(picked, 'message');
    ok &&= S.toggleKind(one, 'ridiculous') === one && S.drawKind(one, '2026-12-05', rand).kind === 'ridiculous' && S.drawKind(S.drawKind(one, '2026-12-05', rand).state, '2026-12-05', rand).kind === 'ridiculous';
    check(ok, 'daily schedule: 7:00, 10:30, 1:00, 4:00, 8:00 with the picked types shuffled', seen.join(' | '));
  }
}

// ZIP writer: valid structure and CRCs.
{
  const a = new Blob([new Uint8Array(70_000).map((_, i) => i % 251)]);
  const b = new Blob(['hello soup']);
  const zip = new Uint8Array(await (await makeZip([{ name: 'a.bin', data: a }, { name: 'notes.txt', data: b }])).arrayBuffer());
  const dv = new DataView(zip.buffer);
  const eocd = zip.length - 22;
  const count = dv.getUint16(eocd + 10, true);
  const cdOff = dv.getUint32(eocd + 16, true);
  let ok = dv.getUint32(eocd, true) === 0x06054b50 && count === 2;
  let p = cdOff;
  for (let i = 0; i < count && ok; i++) {
    ok = dv.getUint32(p, true) === 0x02014b50;
    const crc = dv.getUint32(p + 16, true), size = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), loc = dv.getUint32(p + 42, true);
    const dataStart = loc + 30 + dv.getUint16(loc + 26, true);
    ok &&= crc32(zip.subarray(dataStart, dataStart + size)) === crc;
    p += 46 + nlen;
  }
  check(ok, 'ZIP export: valid archive with correct CRCs');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall studio checks passed');
process.exit(failures ? 1 : 0);
