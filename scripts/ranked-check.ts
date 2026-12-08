import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { onRequest as pagesRequest } from '../functions/api/[[path]]';
import { checkProduction } from './check-production.mjs';
import { makeApi } from '../server/api';
import { Dictionary } from '../src/game/dictionary';
import { easternDateKey, secondsUntilNextBowl } from '../src/game/daily';
import { InvalidReplay, RANKED_VERSION, RankedInput, replayRanked, validateReplay } from '../src/game/ranked';
import { scoreWord } from '../src/game/rules';
import { SPEEDRUN_RANKED_SECONDS, canMakeWord, fmtRun } from '../src/game/speedrun';
import { GameSession } from '../src/game/session';
import { GOLD_AT_ONCE } from '../src/game/letters';
import { DOUBLE_SECONDS, canSpell } from '../src/game/orders';
import { NO_UPGRADES, priceOf, type Upgrades } from '../src/game/upgrades';

const words = readFileSync(new URL('../public/data/words-v1.txt', import.meta.url), 'utf8');
const blockedNames = readFileSync(new URL('./blocklist.txt', import.meta.url), 'utf8');
const dictionary = Dictionary.parse(words);
const day = easternDateKey();
const db = new PGlite();
const players = {
  a: 'aaaaaaaa-1111-4111-8111-111111111111',
  b: 'bbbbbbbb-2222-4222-8222-222222222222',
  c: 'cccccccc-3333-4333-8333-333333333333',
};
const tokens: Record<string, { id: string; is_anonymous: boolean }> = Object.fromEntries(Object.entries(players).map(([name, id]) => [`test.auth.for_${name}`, { id, is_anonymous: name !== 'c' }]));
const proxySecret = 'test-proxy-secret-for-local-only';

/** Plays one word (with a golden letter, if asked) and lets the clock run out. */
function dragAndFinish(seed: number, upgrades: Upgrades = NO_UPGRADES, golden = false) {
  const session = new GameSession({ mode: 'play', seed, dict: dictionary, upgrades });
  const ranked = new RankedInput(session);
  session.start();
  const tiles = session.world.bodies;
  const center = (body: (typeof tiles)[number]) => ({ x: body.rx, y: body.ry });
  let served = false;
  outer: for (const a of tiles) for (const b of tiles) for (const c of tiles) {
    if (a === b || b === c || c === a || !dictionary.has(a.ch + b.ch + c.ch)) continue;
    if (golden && !a.gold && !b.gold && !c.gold) continue;
    if (Math.hypot(a.rx - b.rx, a.ry - b.ry) > 26 || Math.hypot(b.rx - c.rx, b.ry - c.ry) > 26) continue;
    if (!ranked.press(center(a), false)) continue;
    ranked.move([center(b), center(c)]);
    if (session.wordStatus() === 'valid') {
      ranked.step();
      ranked.release();
      // The soup moves during that tick and can break the drag; only stop once a word has scored.
      if (session.found.length) {
        served = true;
        break outer;
      }
      continue;
    }
    ranked.cancel();
  }
  assert.ok(served, `no word could be served in bowl ${seed}`);
  while (session.status === 'playing') ranked.advance(1 / 60);
  const expected = session.summary();
  assert.ok(expected.score > 0, `bowl ${seed} finished without points`);
  return { events: ranked.events, expected };
}

/** Empties a speedrun bowl: drags the first word whose letters can be reached one after another. */
function clearBowl(seed: number) {
  const session = new GameSession({ mode: 'play', seed, dict: dictionary, speedrun: true });
  const live = new RankedInput(session);
  let rescues = 0;
  session.on((e) => { if (e.type === 'rescue') rescues++; });
  session.start();
  const tryWord = (word: string) => {
    const used: typeof session.world.bodies = [];
    for (const ch of word.toUpperCase()) {
      const from = used.at(-1);
      const next = session.world.bodies.filter((b) => b.ch === ch && !used.includes(b))
        .sort((a, b) => from ? Math.hypot(a.rx - from.rx, a.ry - from.ry) - Math.hypot(b.rx - from.rx, b.ry - from.ry) : 0)[0];
      if (!next) return;
      used.push(next);
    }
    // Like a person, skip a path that runs over another letter.
    const clear = used.every((to, i) => {
      const from = used[i - 1];
      if (!from) return true;
      const dx = to.rx - from.rx, dy = to.ry - from.ry;
      return session.world.bodies.every((o) => {
        if (o === from || o === to) return true;
        const t = Math.max(0, Math.min(1, ((o.rx - from.rx) * dx + (o.ry - from.ry) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(from.rx + t * dx - o.rx, from.ry + t * dy - o.ry) > 7;
      });
    });
    if (!clear || !live.press({ x: used[0].rx, y: used[0].ry }, false)) return;
    for (const body of used.slice(1)) {
      live.step();
      live.move([{ x: body.rx, y: body.ry }]);
    }
    live.step();
    if (session.currentWord.toLowerCase() === word) live.release();
    else live.cancel();
  };
  while (session.status === 'playing') {
    const served = new Set(session.found.map((f) => f.word));
    const before = session.found.length;
    for (const word of dictionary.everyday) {
      if (session.found.length > before || session.status !== 'playing') break;
      if (!served.has(word) && canMakeWord({ everyday: [word] } as unknown as Dictionary, session.world.bodies.map((b) => b.ch), served)) tryWord(word);
    }
    for (let i = 0; i < 30 && session.status === 'playing'; i++) live.advance(1 / 60);
  }
  return { events: live.events, expected: session.summary(), rescues, left: session.world.bodies.length };
}

async function rpc(name: string, args: unknown[]) {
  assert.match(name, /^ws_[a-z_]+$/);
  const paramList = args.map((_, index) => `$${index + 1}`).join(',');
  const result = await db.query<{ result: unknown }>(`select public.${name}(${paramList}) as result`, args);
  return result.rows[0].result;
}

/** Stands in for Supabase Auth, Storage and PostgREST, backed by the local database. */
const upstream = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const address = new URL(String(input));
  const headers = new Headers(init?.headers);
  if (address.pathname === '/auth/v1/user') {
    const token = headers.get('authorization')?.slice(7) ?? '';
    return Response.json(tokens[token] ?? {}, { status: tokens[token] ? 200 : 401 });
  }
  assert.equal(headers.get('apikey'), 'service');
  if (address.pathname.startsWith('/storage/v1/object/authenticated/run-clips/')) {
    const id = address.pathname.split('/').at(-1);
    assert.equal(headers.get('range'), 'bytes=0-11');
    const { rows } = await db.query("select 1 from storage.objects where bucket_id = 'run-clips' and name = $1", [id]);
    return new Response(rows.length ? new Uint8Array([0, 0, 0, 12, 102, 116, 121, 112, 105, 115, 111, 109]) : null,
      { status: rows.length ? 206 : 404 });
  }
  if (address.pathname.startsWith('/storage/v1/object/sign/run-clips/')) {
    const { expiresIn } = JSON.parse(String(init?.body));
    assert.ok(expiresIn <= 3600 && expiresIn > 0);
    return Response.json({ signedURL: address.pathname.replace('/storage/v1', '') + '?token=test-video' });
  }
  if (address.pathname === '/storage/v1/object/run-clips' && init?.method === 'DELETE') {
    const { prefixes } = JSON.parse(String(init.body));
    // The mock emulates Storage API deletion for the local SQL fixture.
    await db.query("delete from storage.objects where bucket_id = 'run-clips' and name = any($1)", [prefixes]);
    return Response.json([]);
  }
  const params = JSON.parse(String(init?.body));
  // Call the migration functions by their PostgREST argument names.
  const name = address.pathname.split('/').at(-1)!;
  const keys = Object.keys(params);
  assert.match(name, /^ws_[a-z_]+$/);
  const binds = keys.map((key, index) => {
    assert.match(key, /^p_[a-z_]+$/);
    return `${key} => $${index + 1}`;
  }).join(',');
  const result = await db.query<{ result: unknown }>(`select public.${name}(${binds}) as result`, Object.values(params));
  return Response.json(result.rows[0].result);
};
const api = makeApi({
  url: 'http://test.supabase.invalid', publicKey: 'public', serviceKey: 'service',
  proxySecret, seedSecret: 'local-test-seed-secret', words, blockedNames,
}, upstream);

function request(route: string, player?: string, body?: object, authenticatedProxy = true) {
  return api(new Request(`http://test.supabase.invalid/functions/v1/wordsoup/${route}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'x-wordsoup-client': 'local',
      'x-wordsoup-proxy': authenticatedProxy ? proxySecret : 'wrong',
      ...(player ? { authorization: `Bearer test.auth.for_${player}` } : {}) },
    body: body && JSON.stringify(body),
  }));
}

try {
  assert.equal(secondsUntilNextBowl(new Date('2026-03-08T05:00:00Z')), 23 * 3600);
  assert.equal(secondsUntilNextBowl(new Date('2026-11-01T04:00:00Z')), 25 * 3600);
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (bucket_id text, name text, metadata jsonb, primary key (bucket_id, name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated;
    grant insert on storage.objects to anon, authenticated;`);
  for (const id of Object.values(players)) await db.query('insert into auth.users values ($1)', [id]);
  const migrate = (name: string) => db.exec(readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8'));
  for (const migration of ['202612010001_wordsoup.sql', '202612020001_lifetime_points.sql', '202612020003_run_clips.sql', '202612030001_start_retry_and_bonus_moderation.sql', '202612060001_croutons.sql', '202612060002_golden_letters.sql', '202612060003_endless_upgrades.sql', '202612070001_player_stats.sql', '202612070002_unfinished_runs.sql']) {
    await migrate(migration);
  }
  {
    // Games from before every run counted keep their points: the day's and lifetime totals start from them.
    await db.query('select word_soup.touch_player($1, false, $2::date, $3)', [players.b, day, 'direct']);
    await db.query(`insert into word_soup.runs(player_id, day, seed, rules, status, score, points, summary)
      values ($1, $2::date, 1, 1, 'verified', 700, 770, '{"wordCount":7}')`, [players.b, day]);
    await db.query(`insert into word_soup.bonus_runs(player_id, kind, day, seed, rules, status, score, points, summary)
      values ($1, 'practice', $2::date, 2, 1, 'verified', 900, 990, '{"wordCount":9}')`, [players.b, day]);
    await db.query('insert into word_soup.lifetime(player_id, points, games) values ($1, 1760, 2)', [players.b]);
    await migrate('202612070003_every_run_counts.sql');
    const old = await (await request('profile', 'b')).json();
    assert.deepEqual([old.points, old.today, old.games, old.best, old.words, old.streak], [1760, 1760, 2, 900, 16, 1]);
    assert.deepEqual((await (await request('leaderboard?period=daily')).json()).rows.map((r: { value: number }) => r.value), [1760]);
    // Speedruns finished before they had their own counter are in it.
    await db.query(`insert into word_soup.bonus_runs(player_id, kind, day, seed, rules, status, score, time_ms, summary)
      values ($1, 'speedrun', $2::date, 3, 1, 'verified', 100, 61000, '{"wordCount":20}')`, [players.b, day]);
    await db.query('update word_soup.lifetime set games = 3 where player_id = $1', [players.b]);
    await migrate('202612080001_leaderboard_details.sql');
    const board = async (period: string) => (await request(`leaderboard?period=${period}`)).json();
    const guest = old.username;
    assert.deepEqual(await board('points'), { more: false, players: 1, games: 2, record: { username: guest, value: 900 },
      rows: [{ rank: 1, username: guest, value: 1760, total: 1760, today: 1760, best: 900, games: 2 }] });
    assert.deepEqual(await board('speed-all'), { more: false, players: 1, games: 1, record: { username: guest, value: 61000, day },
      rows: [{ rank: 1, username: guest, value: 61000, best: 61000, today: 61000, day, words: 20, games: 1 }] });
    await db.query('delete from word_soup.players where id = $1', [players.b]);
  }
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select * from word_soup.runs'), /permission denied/);
  await assert.rejects(db.query(`select public.ws_leaderboard('daily', current_date, 0, 20)`), /permission denied/);
  await db.exec('reset role; set role service_role');
  const emptyBoard = await rpc('ws_leaderboard', ['daily', day, 0, 20]);
  assert.deepEqual(emptyBoard, { rows: [], more: false, record: null, players: 0, games: 0 });
  await db.exec('reset role');

  assert.equal((await request('profile', 'a', undefined, false)).status, 404);
  assert.equal((await request('profile')).status, 401);

  const clipId = 'dddddddd-4444-4444-8444-444444444444';
  const reserve = { action: 'reserve', id: clipId, mime: 'video/mp4' };
  const publish = { action: 'publish', id: clipId };
  const watch = `watch?id=${clipId}`;
  const { rows: [bucket] } = await db.query<{ public: boolean }>("select public from storage.buckets where id = 'run-clips'");
  assert.equal(bucket.public, false);
  assert.equal((await request('share-run', undefined, reserve)).status, 401);
  assert.equal((await request('share-run', 'a', { ...reserve, mime: 'text/html' })).status, 400);
  assert.equal((await request('share-run', 'a', reserve)).status, 200);
  assert.equal((await request(watch)).status, 404);
  assert.equal((await request('share-run', 'a', publish)).status, 400);
  assert.equal((await request('share-run', 'b', publish)).status, 404);
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${players.b}'`);
  const insertClip = () => db.query(
    "insert into storage.objects values ('run-clips', $1, '{\"size\":12,\"mimetype\":\"video/mp4\"}')", [clipId]);
  await assert.rejects(insertClip(), /row-level security/);
  await db.exec(`set request.jwt.claim.sub = '${players.a}'`);
  await assert.rejects(db.query('select public.ws_clip_watch($1)', [clipId]), /permission denied/);
  await insertClip();
  await db.exec('reset role; reset request.jwt.claim.sub');
  assert.deepEqual(await (await request('share-run', 'a', publish)).json(), { path: `/watch/?v=${clipId}` });
  assert.deepEqual(await (await request('share-run', 'a', reserve)).json(), { published: true, mime: 'video/mp4' });
  const playback = await request(watch);
  assert.equal(playback.headers.get('cache-control'), 'no-store');
  assert.match((await playback.json()).url, /\/storage\/v1\/object\/sign\/run-clips\/.+\?token=test-video$/);
  await db.query("update word_soup.run_clips set expires_at = now() - interval '1 minute' where id = $1", [clipId]);
  assert.equal((await request(watch)).status, 404);
  assert.equal((await request('share-run', 'a', { ...reserve, id: crypto.randomUUID() })).status, 200);
  assert.equal((await db.query('select 1 from storage.objects where name = $1', [clipId])).rows.length, 0);
  assert.equal((await db.query('select 1 from word_soup.run_clips where id = $1', [clipId])).rows.length, 0);
  assert.equal((await request('admin', 'a')).status, 403);
  const play = async (player: string, kind = 'ranked', extra: object = {}) =>
    (await request('play', player, { version: RANKED_VERSION, kind, source: 'social', ...extra })).json();
  const finish = (player: string, id: string, events: unknown, extra: object = {}) =>
    request('finish', player, { id, version: RANKED_VERSION, events, ...extra });
  /** Moves a bowl's start into the past. */
  const age = (id: string, seconds: number) =>
    db.query('update word_soup.bonus_runs set issued_at = now() - make_interval(secs => $2) where id = $1', [id, seconds]);
  assert.equal((await request('play', 'a', { version: RANKED_VERSION, kind: 'practice' })).status, 400);
  assert.equal((await request('play', 'a', { version: 1, kind: 'ranked' })).status, 409);
  const ticket = await play('a');
  const second = await play('b');
  assert.notEqual(second.seed, ticket.seed, 'every game is a fresh bowl');
  assert.deepEqual(ticket.upgrades, NO_UPGRADES, 'a new player has no upgrades yet');
  assert.equal((await finish('a', ticket.id, [])).status, 409, 'the bowl clock must have run');
  assert.equal((await finish('b', ticket.id, [])).status, 409, 'another player cannot claim the bowl');
  await age(ticket.id, 1000);
  await age(second.id, 95);

  const fixture = dragAndFinish(ticket.seed);
  assert.ok(fixture.expected.score > 0);
  const started = performance.now();
  assert.deepEqual(replayRanked(ticket.seed, dictionary, validateReplay(fixture.events)), fixture.expected);
  console.log(`Authoritative 90-second replay: ${Math.round(performance.now() - started)} ms in local Node`);
  {
    // Bowls may be paused: a pause cancels the drag in progress and freezes the tick clock.
    const session = new GameSession({ mode: 'play', seed: 12345, dict: dictionary });
    const live = new RankedInput(session);
    session.start();
    for (let i = 0; i < 300; i++) live.advance(1 / 60);
    const [a, b] = session.world.bodies;
    assert.ok(live.press({ x: a.rx, y: a.ry }, false));
    live.move([{ x: b.rx, y: b.ry }]);
    live.cancel();
    session.setPaused(true);
    for (let i = 0; i < 600; i++) live.advance(1 / 60);
    session.setPaused(false);
    while (session.status === 'playing') live.advance(1 / 60);
    assert.deepEqual(replayRanked(12345, dictionary, validateReplay(live.events)), session.summary(), 'a paused bowl replays identically');
  }
  {
    // A 1000 Hz mouse sends ~16 coalesced samples per frame. Thinned, a whole bowl of dragging stays
    // far under the event cap, and the live result still equals the replay.
    const session = new GameSession({ mode: 'play', seed: 4242, dict: dictionary });
    const live = new RankedInput(session);
    session.start();
    let at = { x: 0, y: 0 };
    let heading = 1;
    while (session.status === 'playing') {
      if (!live.input.pressed) {
        const tile = session.world.bodies[live.tick % session.world.bodies.length];
        if (live.press({ x: tile.rx, y: tile.ry }, false)) at = { x: tile.rx, y: tile.ry };
        heading = -heading;
      } else {
        // ~1 art px per frame in 16 sub-pixel samples, like a slow, steady drag.
        const samples = Array.from({ length: 16 }, () => (at = { x: at.x + heading * 0.06, y: at.y + 0.035 }));
        live.move(samples);
        if (live.tick % 45 === 44) live.release();
      }
      live.advance(1 / 60);
    }
    assert.ok(!live.overflow && live.events.length < 20_000, `thinned drag trace has ${live.events.length} events`);
    assert.deepEqual(replayRanked(4242, dictionary, validateReplay(JSON.parse(JSON.stringify(live.events)))), session.summary(),
      'a thinned high-rate trace replays to the live result');
  }
  {
    // A word pressed and released within one tick is voided live, exactly as the replay voids it.
    const session = new GameSession({ mode: 'play', seed: ticket.seed, dict: dictionary });
    const live = new RankedInput(session);
    session.start();
    const [first, second, third] = fixture.events;
    assert.ok(live.press({ x: first[2]! / 100, y: first[3]! / 100 }, false));
    live.move([second, third].filter((e) => e[1] === 2).map((e) => ({ x: e[2]! / 100, y: e[3]! / 100 })));
    live.release();
    assert.equal(live.events.at(-1)?.[1], 4, 'a zero-time word is recorded as a cancelled gesture');
    while (session.status === 'playing') live.advance(1 / 60);
    assert.equal(session.score, 0);
    assert.deepEqual(replayRanked(ticket.seed, dictionary, validateReplay(live.events)), session.summary());
  }
  assert.throws(() => validateReplay([[0, 2, 0, 0]]), InvalidReplay);
  assert.throws(() => validateReplay([[1, 0, 1, 1], [0, 3]]), InvalidReplay);
  assert.throws(() => validateReplay([[0, 1, 250001, 2]]), InvalidReplay);

  const submit = () => finish('a', ticket.id, fixture.events, { score: 2_000_000_000 });
  const concurrentFinishes = await Promise.all([submit(), submit()]);
  assert.ok(concurrentFinishes.some((r) => r.ok));
  assert.ok(concurrentFinishes.every((r) => r.ok || r.status === 409));
  const result = await concurrentFinishes.find((r) => r.ok)!.json();
  const score = fixture.expected.score;
  assert.deepEqual([result.score, result.points, result.multiplier, result.today, result.todayGames, result.lifetime, result.best, result.newBest],
    [score, score, 1, score, 1, score, score, true]);
  assert.equal(result.croutons, Math.floor(score / 500));
  assert.equal(result.balance, result.croutons);
  assert.deepEqual(await (await submit()).json(), result, 'a retry returns the same award');
  assert.equal((await finish('b', second.id, fixture.events, { automated: true })).status, 400);
  assert.equal((await finish('b', second.id, [[0, 0, 25500, 25500], [1, 3]])).status, 422);

  assert.equal((await request('username', 'a', { name: 'soup_taster' })).status, 200);
  assert.equal((await request('username', 'b', { name: 'soup_taster' })).status, 409);
  assert.equal((await request('username', 'b', { name: 'slahie_support' })).status, 400);
  const profile = await (await request('profile', 'a')).json();
  assert.equal(profile.games, 1);
  assert.equal(profile.best, fixture.expected.score);
  tokens['test.auth.for_a'].is_anonymous = false;
  const converted = await (await request('profile', 'a')).json();
  assert.equal(converted.registered, true);
  assert.deepEqual(converted.history, profile.history);

  // Every game counts, however many are played, and the totals add up.
  let total = score;
  let best = score;
  const bowls: string[] = [ticket.id];
  for (let game = 2; game <= 14; game++) {
    const bowl = await play('a');
    const run = dragAndFinish(bowl.seed);
    await age(bowl.id, 1000 - (game - 1) * 60); // 60 seconds after the one before: impossible for a person
    if (game === 2) {
      const overlap = await finish('a', bowl.id, run.events);
      assert.equal(overlap.status, 409, 'two bowls played at the same time cannot both count');
      assert.equal((await overlap.json()).code, 'closed');
    }
    await db.query("update word_soup.bonus_runs set issued_at = now() - interval '95 seconds' where id = $1", [bowl.id]);
    const done = await (await finish('a', bowl.id, run.events)).json();
    total += run.expected.score;
    assert.deepEqual([done.points, done.today, done.todayGames, done.lifetime, done.newBest],
      [run.expected.score, total, game, total, run.expected.score > best]);
    best = Math.max(best, run.expected.score);
    await age(bowl.id, 1000 + game * 100); // out of the next one's way
    bowls.push(bowl.id);
    await db.exec('delete from word_soup.rate_limits');
  }

  const host = await play('a', 'versus');
  assert.match(host.sig, /^[0-9a-f]{32}$/);
  const guestTicket = await play('b', 'versus', { seed: host.seed, sig: host.sig });
  assert.equal(guestTicket.seed, host.seed);
  assert.ok(guestTicket.id);
  assert.equal((await request('play', 'b', { version: RANKED_VERSION, kind: 'versus', seed: (host.seed + 1) >>> 0, sig: host.sig })).status, 400);
  assert.equal((await play('b', 'versus', { seed: host.seed, sig: host.sig })).id, null, 'one bowl earns points once per player');

  for (const period of ['daily', 'points']) {
    const around = await (await request(`around?period=${period}`, 'a')).json();
    assert.deepEqual([around.place, around.players], [1, 1]);
    assert.deepEqual(around.rows, [{ rank: 1, pos: 1, username: 'soup_taster', value: total, me: true }]);
    assert.deepEqual((await (await request(`leaderboard?period=${period}`)).json()).rows.map((r: { rank: number; username: string; value: number; today: number; total: number }) =>
      [r.rank, r.username, r.value, r.today, r.total]), [[1, 'soup_taster', total, total, total]]);
    assert.equal(await (await request(`around?period=${period}`, 'b')).json(), null, 'no placing without a verified game');
  }
  for (const period of ['weekly', 'skill', 'all']) assert.equal((await request(`leaderboard?period=${period}`)).status, 400);
  const pointsProfile = await (await request('profile', 'a')).json();
  assert.deepEqual([pointsProfile.points, pointsProfile.today, pointsProfile.games, pointsProfile.best, pointsProfile.streak, pointsProfile.bestTime],
    [total, total, 14, best, 1, null]);
  assert.deepEqual(pointsProfile.history, [{ day, points: total, games: 14 }]);

  // Streaks count consecutive days with a finished game, ending today or yesterday.
  await db.exec('begin');
  const streakOf = async (back: number[]) => {
    await db.query('delete from word_soup.daily_points where player_id = $1', [players.b]);
    for (const d of back) {
      await db.query('insert into word_soup.daily_points(day, player_id, points, games) values ($2::date - $3::integer, $1, 10, 1)', [players.b, day, d]);
    }
    const row = await db.query<{ streak: number; bonus: string }>(
      'select word_soup.streak($1, $2::date) as streak, word_soup.streak_bonus(word_soup.streak($1, $2::date)) as bonus', [players.b, day]);
    return [row.rows[0].streak, Number(row.rows[0].bonus)];
  };
  assert.deepEqual(await streakOf([]), [0, 1]);
  assert.deepEqual(await streakOf([2, 3, 4]), [0, 1], 'a missed day breaks the streak');
  assert.deepEqual(await streakOf([1, 2, 3]), [3, 1.1], 'yesterday keeps the streak alive');
  assert.deepEqual(await streakOf([0, 1, 2, 3, 4, 5, 6, 9]), [7, 1.2]);
  assert.deepEqual(await streakOf(Array.from({ length: 30 }, (_, i) => i)), [30, 1.5]);
  await db.exec('rollback');
  assert.equal((await request('moderate', 'b', { id: ticket.id, action: 'remove_result' })).status, 403);
  await db.query('insert into word_soup.admins values ($1)', [players.c]);
  const admin = await (await request('admin', 'c')).json();
  assert.deepEqual([admin.started, admin.completed, admin.speedStarted], [15, 14, 0]);
  assert.equal(admin.flags[0].id, second.id);
  {
    // Why b's ranked bowl never finished. The last report stands, but going out of sight doesn't replace a quit.
    await db.exec('begin');
    await db.query("update word_soup.bonus_runs set status = 'issued', claimed_at = null, flag = null where id = $1", [second.id]);
    const left = (player: string, reason: string, at: number) => request('left', player, { id: second.id, reason, second: at });
    const unfinished = async () => (await (await request('admin', 'c')).json()).unfinished;
    assert.deepEqual(await unfinished(), [], 'a fresh ticket may still finish');
    assert.equal((await left('b', 'bored', 5)).status, 400);
    assert.equal((await left('b', 'quit', 91)).status, 400);
    assert.equal((await left('a', 'quit', 5)).status, 200);
    assert.deepEqual(await unfinished(), [], 'only the run’s own player can report it');
    for (const reason of ['hidden', 'quit', 'hidden']) assert.equal((await left('b', reason, 12)).status, 200);
    assert.deepEqual(await unfinished(), [{ reason: 'quit', from: 10, total: 1 }]);
    await db.query("update word_soup.bonus_runs set left_reason = null, left_second = null, issued_at = now() - interval '21 minutes' where id = $1", [second.id]);
    assert.deepEqual(await unfinished(), [{ reason: 'unknown', from: null, total: 1 }]);
    await db.query('update word_soup.bonus_runs set claimed_at = now() where id = $1', [second.id]);
    assert.deepEqual(await unfinished(), [{ reason: 'check', from: null, total: 1 }]);
    await db.exec('rollback');
    // b started a ranked bowl but never finished one, so only a is active.
    assert.deepEqual([admin.dau, admin.mau, admin.totalBowls], [1, 1, 14], 'active players have a verified bowl');
    await db.exec('begin');
    await db.query('select word_soup.touch_player($1, true, $2::date, $3)', [players.c, day, 'direct']);
    await db.query(`insert into word_soup.bonus_runs(player_id, kind, day, seed, rules, status, score) values ($1, 'ranked', $2::date, 1, 1, 'verified', 900)`, [players.c, day]);
    const own = await (await request('admin', 'c')).json();
    assert.deepEqual(own, admin, 'the administrator playing changes no metric');
    assert.equal((await request('play', 'a', { version: RANKED_VERSION, kind: 'ranked', source: 'internal' })).status, 200);
    const internal = await (await request('admin', 'c')).json();
    assert.deepEqual([internal.dau, internal.mau, internal.totalBowls, internal.started, internal.completed], [0, 0, 0, 1, 0],
      'a guest in an administrator browser is left out, including its earlier bowls');
    assert.equal(internal.flags.length, admin.flags.length, 'moderation still sees every flag');
    await db.exec('rollback');
  }
  // Removing a result takes back its points, its game and its best score.
  await db.query("update word_soup.bonus_runs set flag = 'Several words served less than 200 ms apart', finished_at = now() where id = $1", [bowls[1]]);
  const { flags } = await (await request('admin', 'c')).json();
  assert.deepEqual([flags[0].id, flags[0].kind], [bowls[1], 'ranked'], 'flagged games reach moderation');
  for (const id of bowls.slice(1)) {
    assert.equal((await request('moderate', 'c', { id, action: 'remove_result' })).status, 200);
    await db.exec('delete from word_soup.rate_limits');
  }
  const trimmed = await (await request('profile', 'a')).json();
  assert.deepEqual([trimmed.points, trimmed.today, trimmed.games, trimmed.best, trimmed.words], [score, score, 1, score, fixture.expected.words.length]);
  assert.equal((await request('moderate', 'c', { id: ticket.id, action: 'remove_result' })).status, 200);
  for (const period of ['daily', 'points']) assert.deepEqual((await (await request(`leaderboard?period=${period}`)).json()).rows, []);
  assert.equal((await submit()).status, 409);
  {
    // Speedruns: unlimited, ranked by time, worth no points. Every replay is checked like any other game.
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const bowl = await play('b', 'speedrun');
      const run = clearBowl(bowl.seed);
      assert.equal(run.left, 0, 'every speedrun can be finished');
      assert.ok(run.expected.time! > 0 && run.expected.time! < SPEEDRUN_RANKED_SECONDS * 1000);
      assert.deepEqual(replayRanked(bowl.seed, dictionary, validateReplay(run.events, SPEEDRUN_RANKED_SECONDS), NO_UPGRADES, false, true), run.expected);
      runs.push({ ...bowl, ...run, time: run.expected.time! });
    }
    console.log(`Speedruns by the test player: ${runs.map((r) => `${fmtRun(r.time)} (${r.rescues} rescues)`).join(', ')}`);
    runs.sort((x, y) => y.time - x.time);
    const [slow, middle, fast] = runs;
    const early = await play('b', 'speedrun');
    assert.equal((await finish('b', early.id, clearBowl(early.seed).events)).status, 422, 'a run cannot be longer than the time since it started');
    const undone = await play('b', 'speedrun');
    await age(undone.id, 400);
    assert.equal((await finish('b', undone.id, [])).status, 422, 'the bowl must be emptied');
    for (const [run, newBest] of [[middle, true], [slow, false], [fast, true]] as const) {
      await age(run.id, run.time / 1000 + 5);
      const done = await (await finish('b', run.id, run.events)).json();
      assert.deepEqual([done.time, done.newBest, done.points, done.croutons, done.today], [run.time, newBest, 0, 0, 0]);
      assert.equal(done.best, run === fast ? fast.time : middle.time);
    }
    for (const period of ['speed', 'speed-all']) {
      assert.deepEqual((await (await request(`leaderboard?period=${period}`)).json()).rows.map((r: { value: number }) => r.value), [fast.time], 'one row per player: the fastest');
      assert.equal((await (await request(`around?period=${period}`, 'b')).json()).value, fast.time);
    }
    assert.deepEqual((await (await request('leaderboard?period=points')).json()).rows, [], 'speedruns stay off the points boards');
    const raced = await (await request('leaderboard?period=speed-all')).json();
    assert.deepEqual([raced.players, raced.games, raced.record.value, raced.rows[0].games, raced.rows[0].words],
      [1, 3, fast.time, 3, fast.expected.words.length], 'refused runs are not counted');
    const runner = await (await request('profile', 'b')).json();
    assert.deepEqual([runner.bestTime, runner.games, runner.streak, runner.best], [fast.time, 3, 1, 0]);
    // Old speedruns are cleared away, except each player's fastest.
    await db.exec('begin');
    await db.exec("update word_soup.bonus_runs set day = day - 40; select word_soup.maintenance()");
    assert.deepEqual((await (await request('leaderboard?period=speed')).json()).rows, [], 'the daily board resets');
    const kept = await (await request('leaderboard?period=speed-all')).json();
    assert.deepEqual([kept.rows[0].value, kept.rows[0].today, kept.games], [fast.time, null, 3], 'cleared runs stay counted');
    assert.equal((await db.query('select 1 from word_soup.bonus_runs')).rows.length, 1);
    await db.exec('rollback');
    assert.equal((await request('moderate', 'c', { id: fast.id, action: 'remove_result' })).status, 200);
    const left = await (await request('leaderboard?period=speed-all')).json();
    assert.deepEqual([left.rows[0].value, left.record.value, left.games], [middle.time, middle.time, 2], 'a removed record falls to the next run');
    await db.exec('delete from word_soup.rate_limits');
  }
  {
    // A crowded board: someone in the middle sees the top three and their neighbours.
    await db.exec(`insert into auth.users(id) select gen_random_uuid() from generate_series(1, 21);
      insert into word_soup.players(id, username, registered) select id, word_soup.guest_name(id), false from auth.users
        where id not in (select id from word_soup.players) and id not in (select player_id from word_soup.admins);
      insert into word_soup.daily_points(day, player_id, points, games)
        select '2026-01-01', id, row_number() over (order by id) * 50, 1 from word_soup.players where id not in (select player_id from word_soup.daily_points) limit 21;`);
    const mid = await db.query<{ id: string }>("select player_id as id from word_soup.daily_points where day = '2026-01-01' order by points desc offset 9 limit 1");
    const near = await db.query<{ result: { place: number; players: number; rows: { pos: number; me: boolean }[] } }>(
      "select public.ws_around($1, '2026-01-01', 'daily') as result", [mid.rows[0].id]);
    const view = near.rows[0].result;
    assert.deepEqual([view.place, view.players], [10, 21]);
    assert.deepEqual(view.rows.map((r) => r.pos), [1, 2, 3, 8, 9, 10, 11, 12]);
    assert.deepEqual(view.rows.filter((r) => r.me).map((r) => r.pos), [10]);
  }
  {
    // Direct mode (Workers Paid): the Pages Function verifies in-process and never calls the Supabase verifier.
    const d = 'dddddddd-5555-4555-8555-555555555555';
    tokens['test.auth.for_d'] = { id: d, is_anonymous: true };
    await db.query('insert into auth.users values ($1)', [d]);
    let dictionaryLoads = 0;
    const env = {
      WORDSOUP_SUPABASE_URL: 'http://test.supabase.invalid', WORDSOUP_PUBLIC_KEY: 'public',
      WORDSOUP_SERVICE_KEY: 'service', WORDSOUP_SEED_SECRET: 'local-test-seed-secret',
      ASSETS: { fetch: async (input: Request | string | URL) => {
        assert.equal(new URL(input instanceof Request ? input.url : String(input)).pathname, '/data/words-v1.txt');
        dictionaryLoads++;
        return new Response(words);
      } },
    };
    const page = (route: string, body?: object, authorization = 'Bearer test.auth.for_d') => pagesRequest({
      request: new Request(`https://wordsoup.test/api/${route}`, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { Origin: 'https://wordsoup.test', 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9', Authorization: authorization },
      }),
      env, waitUntil: () => {},
    });
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      assert.ok(!new URL(String(input)).pathname.startsWith('/functions/'), 'direct mode must not call the Supabase verifier');
      return upstream(input, init);
    };
    try {
      const started = await page('play', { version: RANKED_VERSION, kind: 'ranked' });
      assert.equal(started.status, 200);
      const run = await started.json();
      assert.equal((await page('finish', { id: run.id, version: RANKED_VERSION, events: [] })).status, 409);
      await age(run.id, 95);
      const played = dragAndFinish(run.seed);
      const finished = await page('finish', { id: run.id, version: RANKED_VERSION, events: played.events });
      assert.equal(finished.status, 200);
      assert.equal((await finished.json()).score, played.expected.score);
      assert.equal((await page('profile')).status, 200);
      assert.equal((await page('profile', undefined, 'Bearer not.a.real.session.token')).status, 401);
      await db.query('update word_soup.kitchen set croutons = 2');
      const purchase = await page('buy', { upgrade: 'golden' });
      assert.equal(purchase.status, 200, 'the Pages Function forwards kitchen purchases to the API');
      assert.equal((await purchase.json()).levels.golden, 1);
      assert.equal(dictionaryLoads, 1, 'the isolate keeps the parsed dictionary');
    } finally {
      globalThis.fetch = fetchBefore;
    }
    console.log('Pages direct mode verified a ranked replay in-process with the shared dictionary.');
  }
  {
    // Croutons buy kitchen upgrades, and ranked bowls are replayed with the levels they were issued with.
    const e = 'eeeeeeee-6666-4666-8666-666666666666';
    tokens['test.auth.for_e'] = { id: e, is_anonymous: true };
    await db.query('insert into auth.users values ($1)', [e]);
    const prices = await db.query<{ p: number[] }>('select array(select word_soup.upgrade_price(\'salt\', l)::float8 from generate_series(0, 500) l) as p');
    assert.deepEqual(prices.rows[0].p, Array.from({ length: 501 }, (_, l) => priceOf('salt', l)), 'SQL prices match src/game/upgrades.ts');
    const pepper = await db.query<{ p: number[] }>("select array(select word_soup.upgrade_price('pepper', l)::float8 from generate_series(0, 20) l) as p");
    assert.deepEqual(pepper.rows[0].p, Array.from({ length: 21 }, (_, l) => priceOf('pepper', l)));

    const first = await play('e');
    assert.deepEqual(first.upgrades, NO_UPGRADES);
    const firstRun = dragAndFinish(first.seed);
    await age(first.id, 300);
    const firstAward = await (await finish('e', first.id, firstRun.events)).json();
    assert.equal(firstAward.croutons, Math.floor(firstRun.expected.score / 500), 'a low score earns no croutons by itself');
    await db.query('update word_soup.kitchen set croutons = 2 where player_id = $1', [e]);

    const buy = (upgrade: string) => request('buy', 'e', { upgrade });
    const bought = await (await buy('golden')).json();
    assert.equal(bought.croutons, 2 - priceOf('golden', 0));
    assert.equal(bought.levels.golden, 1);
    assert.equal((await buy('oven')).status, 400);
    await db.query('update word_soup.kitchen set croutons = 0 where player_id = $1', [e]);
    const poor = await buy('golden');
    assert.equal(poor.status, 409, 'an upgrade needs enough croutons');
    assert.equal((await poor.json()).code, 'buy');
    await db.query('update word_soup.kitchen set croutons = 1000 where player_id = $1', [e]);
    await Promise.all([buy('golden'), buy('golden')]);
    for (const id of ['simmer', 'stove', 'salt']) assert.equal((await buy(id)).status, 200);
    const kitchen = (await (await request('profile', 'e')).json()).kitchen;
    assert.deepEqual(kitchen.levels, { golden: 3, simmer: 1, stove: 1, salt: 1, pepper: 0 }, 'two taps at once buy two levels, each paid for');
    assert.equal(kitchen.croutons, 1000 - priceOf('golden', 1) - priceOf('golden', 2) - 3 * priceOf('salt', 0));
    await db.query('update word_soup.kitchen set golden = 250, croutons = $2 where player_id = $1', [e, priceOf('golden', 250) + 500]);
    const endless = await (await buy('golden')).json();
    assert.equal(endless.levels.golden, 251, 'there is always a next level');
    assert.equal(endless.croutons, 500);
    const hot = await (await buy('pepper')).json();
    assert.deepEqual([hot.levels.pepper, hot.croutons], [1, 400]);
    await db.query('update word_soup.kitchen set pepper = 0 where player_id = $1', [e]);
    await db.query('update word_soup.kitchen set golden = 3 where player_id = $1', [e]);

    const upgraded = await play('e');
    const levels = { golden: 3, simmer: 1, stove: 1, salt: 1, pepper: 0 };
    assert.deepEqual(upgraded.upgrades, levels, 'the ticket carries the levels');
    // Buying more after the bowl was issued must not change how it is checked.
    assert.equal((await buy('simmer')).status, 200);
    const upgradedRun = dragAndFinish(upgraded.seed, levels, true);
    {
      const gold = (n: number) => new GameSession({ mode: 'play', seed: upgraded.seed, dict: dictionary, upgrades: { ...NO_UPGRADES, golden: n } })
        .world.bodies.filter((b) => b.gold).map((b) => b.id);
      for (let n = 0; n <= 5; n++) assert.equal(gold(n).length, n, 'one golden letter for each level');
      assert.ok(gold(1).every((id) => gold(5).includes(id)), 'a new level adds a letter and keeps the others');
      const [word] = upgradedRun.expected.words;
      const plain = scoreWord(word.word, word.tier, word.comboLevel).total;
      assert.ok([2, 3, 4].some((times) => word.points === times * plain + 5), 'a golden letter doubles its word, two triple it, and salt adds 5');
      assert.equal(scoreWord('golden', 0, 1, 2).total, 3 * 175);
      assert.equal(scoreWord('golden', 0, 6).total, 4 * 175, 'the first level past the usual top heat is ×4');
      // Past what fits in the bowl, the rest surface as golden letters are used.
      const many = new GameSession({ mode: 'play', seed: 777, dict: dictionary, upgrades: { ...NO_UPGRADES, golden: 33 } });
      const inBowl = () => many.world.bodies.filter((b) => b.gold).length;
      assert.equal(inBowl(), GOLD_AT_ONCE);
      many.start();
      const [a, b, c] = ['C', 'A', 'T'].map((ch) => many.world.bodies.find((o) => o.gold && o.ch === ch) ?? many.world.bodies.find((o) => o.ch === ch)!);
      many.begin(a); many.extend(b); many.extend(c); many.submit();
      assert.equal(many.found.length, 1);
      const used = GOLD_AT_ONCE - inBowl();
      assert.ok(used > 0);
      for (let i = 0; i < 600; i++) many.update(1 / 60);
      assert.equal(inBowl(), GOLD_AT_ONCE, 'used golden letters are replaced while some are waiting');
    }
    {
      // Spelling the order word starts Double Points. Every bowl gets an order it can spell, and speedruns get none.
      const serve = (g: GameSession, word: string) => {
        const used: typeof g.world.bodies = [];
        for (const ch of word.toUpperCase()) used.push(g.world.bodies.find((b) => b.ch === ch && !used.includes(b))!);
        g.begin(used[0]);
        used.slice(1).forEach((b) => g.extend(b));
        g.submit();
        return g.found.at(-1)!;
      };
      const run = (g: GameSession, seconds: number) => { for (let i = 0; i < seconds * 60; i++) g.update(1 / 60); };
      for (let seed = 1; seed <= 40; seed++) {
        const g = new GameSession({ mode: 'play', seed, dict: dictionary, orders: true });
        g.start();
        run(g, 1);
        assert.match(g.order, /^[a-z]{4,5}$/);
        assert.ok(canSpell(g.order, g.world.bodies));
        const first = serve(g, g.order);
        assert.equal(first.points, scoreWord(first.word, first.tier, 1).total, 'the order word itself scores as usual');
        assert.equal(g.doubleTimer, DOUBLE_SECONDS);
        assert.equal(g.order, '');
        assert.deepEqual(g.summary().orders, [first.word], 'the results list the orders fulfilled');
        run(g, 10);
        const short = [...'AEIOU'].flatMap((v) => [`T${v}N`, `S${v}T`, `R${v}T`, `N${v}T`, `T${v}R`]).find((w) => dictionary.has(w) && canSpell(w, g.world.bodies))!;
        const doubled = serve(g, short);
        assert.equal(doubled.points, 2 * scoreWord(doubled.word, doubled.tier, doubled.comboLevel).total, 'words during Double Points score double');
        run(g, 11.1);
        assert.equal(g.doubleTimer, 0);
        assert.ok(g.order, 'a new order follows');
      }
      const race = new GameSession({ mode: 'play', seed: 1, dict: dictionary, speedrun: true });
      assert.equal(race.summary().orders, undefined, 'speedrun results have no orders section');
      race.start();
      run(race, 2);
      assert.equal(race.order, '');
    }
    {
      // Low Flame really slows the soup: the same bowl drifts less in the same time.
      const drift = (u: Upgrades) => {
        const g = new GameSession({ mode: 'play', seed: 777, dict: dictionary, upgrades: u });
        const start = g.world.bodies.map((b) => [b.x, b.y]);
        g.start();
        for (let i = 0; i < 600; i++) g.update(1 / 60);
        return g.world.bodies.reduce((sum, b, i) => sum + Math.hypot(b.x - start[i][0], b.y - start[i][1]), 0);
      };
      assert.ok(drift({ ...NO_UPGRADES, simmer: 5 }) < drift(NO_UPGRADES) * 0.9, 'Low Flame slows the soup');
      const streak = new GameSession({ mode: 'play', seed: 777, dict: dictionary, upgrades: { ...NO_UPGRADES, stove: 2 } });
      assert.equal(streak.comboWindow, 6.4);
    }
    assert.deepEqual(replayRanked(upgraded.seed, dictionary, validateReplay(upgradedRun.events), levels), upgradedRun.expected);
    assert.throws(() => validateReplay([[90 * 60, 0, 0, 0], [90 * 60 + 1, 3]]), InvalidReplay, 'a replay ends at 90 seconds');
    await age(upgraded.id, 110);
    const award = await (await finish('e', upgraded.id, upgradedRun.events)).json();
    assert.equal(award.score, upgradedRun.expected.score);
    assert.equal(award.croutons, Math.floor(upgradedRun.expected.score / 500), 'upgraded bowls pay croutons for their score');

    for (const kind of ['versus', 'speedrun']) assert.deepEqual((await play('e', kind)).upgrades, NO_UPGRADES, `${kind} bowls never use upgrades`);
    console.log('Passed croutons, kitchen upgrade purchases and upgraded-bowl replay checks.');
  }
  console.log('Passed deterministic scoring, fraud rejection, database grants, account continuity, rankings, stacking points, speedruns, streaks, moderation and concurrent retry checks.');
} finally {
  await db.close();
}

const fetchOriginal = globalThis.fetch;
try {
  globalThis.fetch = async (_input, init) => {
    assert.equal(init?.redirect, 'manual', 'Pages Functions support manual redirect handling.');
    return Response.json({}, { status: 302, headers: { Location: 'https://redirect.invalid/' } });
  };
  const response = await pagesRequest({
    request: new Request('https://staging.invalid/api/leaderboard'),
    env: {
      WORDSOUP_SUPABASE_URL: 'https://supabase.invalid',
      WORDSOUP_PUBLIC_KEY: 'test-public-key',
      WORDSOUP_PROXY_SECRET: 'test-proxy-secret',
    },
    waitUntil: () => {},
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Location'), null);
  console.log('Pages proxy rejects upstream redirects without following or exposing them.');
} finally {
  globalThis.fetch = fetchOriginal;
}

const productionConfig = {
  SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst',
  VITE_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
  VITE_SUPABASE_PUBLIC_KEY: 'sb_publishable_test_fixture',
  VITE_TURNSTILE_SITE_KEY: '0x4AAAAAAAAAAAAAAAAAAAAA',
  SUPABASE_ACCESS_TOKEN: 'test-management-token',
};
const protectedAuth = {
  external_anonymous_users_enabled: true,
  security_captcha_enabled: true,
  security_captcha_provider: 'turnstile',
  site_url: 'https://wordsoup.io/',
  uri_allow_list: 'https://wordsoup.io/',
};
const provider = (auth = protectedAuth, name = 'wordsoup-production') => async (input: string | URL | Request) => {
  const url = new URL(String(input));
  if (url.pathname.endsWith('/config/auth')) return Response.json(auth);
  return Response.json(url.hostname === 'api.supabase.com' ? { name } : {});
};
await checkProduction(productionConfig, provider());
await assert.rejects(checkProduction(productionConfig, provider({
  ...protectedAuth, security_captcha_enabled: false,
})), /Turnstile CAPTCHA/);
await assert.rejects(checkProduction(productionConfig, provider({
  ...protectedAuth, uri_allow_list: 'https://wordsoup.io/**',
})), /allowed redirects/);
await assert.rejects(checkProduction(productionConfig, provider(protectedAuth, 'wordsoup-staging')), /separate/);
await assert.rejects(checkProduction({
  ...productionConfig, VITE_SUPABASE_PUBLIC_KEY: 'sb_secret_test_fixture',
}, provider()), /publishable key/);
console.log('Public launch checks reject disabled CAPTCHA, broad redirects, staging data and private browser keys.');
