import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { onRequest as pagesRequest } from '../functions/api/[[path]]';
import { checkProduction } from './check-production.mjs';
import { makeApi } from '../server/api';
import { Dictionary } from '../src/game/dictionary';
import { easternDateKey, secondsUntilNextBowl } from '../src/game/daily';
import { InvalidReplay, RANKED_VERSION, RankedInput, replayRanked, validateReplay } from '../src/game/ranked';
import { GameSession } from '../src/game/session';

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
const tokens = Object.fromEntries(Object.entries(players).map(([name, id]) => [`test.auth.for_${name}`, { id, is_anonymous: name !== 'c' }]));
const proxySecret = 'test-proxy-secret-for-local-only';

function dragAndFinish(seed: number) {
  const session = new GameSession({ mode: 'daily', seed, dict: dictionary });
  const ranked = new RankedInput(session);
  session.start();
  const tiles = session.world.bodies;
  const center = (body: (typeof tiles)[number]) => ({ x: body.rx, y: body.ry });
  let served = false;
  outer: for (const a of tiles) for (const b of tiles) for (const c of tiles) {
    if (a === b || b === c || c === a || !dictionary.has(a.ch + b.ch + c.ch)) continue;
    if (Math.hypot(a.rx - b.rx, a.ry - b.ry) > 26 || Math.hypot(b.rx - c.rx, b.ry - c.ry) > 26) continue;
    if (!ranked.press(center(a), false)) continue;
    ranked.move([center(b), center(c)]);
    if (session.wordStatus() === 'valid') {
      ranked.step();
      ranked.release();
      served = true;
      break outer;
    }
    ranked.cancel();
  }
  assert.ok(served);
  while (session.status === 'playing') ranked.advance(1 / 60);
  return { events: ranked.events, expected: session.summary() };
}

async function rpc(name: string, args: unknown[]) {
  assert.match(name, /^ws_[a-z_]+$/);
  const paramList = args.map((_, index) => `$${index + 1}`).join(',');
  const result = await db.query<{ result: unknown }>(`select public.${name}(${paramList}) as result`, args);
  return result.rows[0].result;
}

const api = makeApi({
  url: 'http://test.supabase.invalid', publicKey: 'public', serviceKey: 'service',
  proxySecret, seedSecret: 'local-test-seed-secret', words, blockedNames,
}, async (input, init) => {
  const address = new URL(String(input));
  const headers = new Headers(init?.headers);
  if (address.pathname === '/auth/v1/user') {
    const token = headers.get('authorization')?.slice(7) ?? '';
    return Response.json(tokens[token] ?? {}, { status: tokens[token] ? 200 : 401 });
  }
  assert.equal(headers.get('apikey'), 'service');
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
});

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
    create schema auth; create table auth.users (id uuid primary key);`);
  for (const id of Object.values(players)) await db.query('insert into auth.users values ($1)', [id]);
  await db.exec(readFileSync(new URL('../supabase/migrations/202612010001_wordsoup.sql', import.meta.url), 'utf8'));
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select * from word_soup.runs'), /permission denied/);
  await assert.rejects(db.query(`select public.ws_leaderboard('daily', current_date, 0, 20)`), /permission denied/);
  await db.exec('reset role; set role service_role');
  const emptyBoard = await rpc('ws_leaderboard', ['daily', day, 0, 20]);
  assert.deepEqual(emptyBoard, { rows: [], more: false });
  await db.exec('reset role');

  assert.equal((await request('profile', 'a', undefined, false)).status, 404);
  assert.equal((await request('profile')).status, 401);
  assert.equal((await request('admin', 'a')).status, 403);
  const ticketRequest = { version: RANKED_VERSION, source: 'social' };
  const concurrentStarts = await Promise.all([request('start', 'a', ticketRequest), request('start', 'a', ticketRequest)]);
  assert.deepEqual(concurrentStarts.map((r) => r.status).sort(), [200, 409]);
  const ticket = await concurrentStarts.find((r) => r.ok)!.json();
  const second = await (await request('start', 'b', ticketRequest)).json();
  assert.equal(second.seed, ticket.seed);
  assert.equal((await request('finish', 'a', { id: ticket.id, version: RANKED_VERSION, events: [] })).status, 409);
  assert.equal((await request('finish', 'b', { id: ticket.id, version: RANKED_VERSION, events: [] })).status, 409);
  await db.query("update word_soup.runs set issued_at = now() - interval '95 seconds'");

  const fixture = dragAndFinish(ticket.seed);
  assert.ok(fixture.expected.score > 0);
  const started = performance.now();
  assert.deepEqual(replayRanked(ticket.seed, dictionary, validateReplay(fixture.events)), fixture.expected);
  console.log(`Authoritative 90-second replay: ${Math.round(performance.now() - started)} ms in local Node`);
  assert.throws(() => validateReplay([[0, 2, 0, 0]]), InvalidReplay);
  assert.throws(() => validateReplay([[1, 0, 1, 1], [0, 3]]), InvalidReplay);
  assert.throws(() => validateReplay([[0, 1, 250001, 2]]), InvalidReplay);

  const signed = { id: ticket.id, version: RANKED_VERSION, events: fixture.events, score: 2_000_000_000 };
  const concurrentFinishes = await Promise.all([request('finish', 'a', signed), request('finish', 'a', signed)]);
  assert.ok(concurrentFinishes.some((r) => r.ok));
  assert.ok(concurrentFinishes.every((r) => r.ok || r.status === 409));
  const result = await concurrentFinishes.find((r) => r.ok)!.json();
  assert.equal(result.score, fixture.expected.score);
  assert.equal(result.rank, 1);
  assert.deepEqual(await (await request('finish', 'a', signed)).json(), result);
  assert.equal((await request('finish', 'b', { ...signed, id: second.id, automated: true })).status, 400);
  const invalid = await request('finish', 'b', { ...signed, id: second.id, events: [[0, 0, 25500, 25500], [1, 3]] });
  assert.equal(invalid.status, 422);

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
  for (const period of ['daily', 'weekly', 'all']) {
    const board = await (await request(`leaderboard?period=${period}`)).json();
    assert.deepEqual(board.rows, [{ rank: 1, username: 'soup_taster', division: null, value: fixture.expected.score }]);
  }
  assert.equal((await request('moderate', 'b', { id: ticket.id, action: 'remove_result' })).status, 403);
  await db.query('insert into word_soup.admins values ($1)', [players.c]);
  const admin = await (await request('admin', 'c')).json();
  assert.equal(admin.started, 2);
  assert.equal(admin.completed, 1);
  assert.equal(admin.flags[0].id, second.id);
  assert.equal((await request('moderate', 'c', { id: ticket.id, action: 'remove_result' })).status, 200);
  const removed = await (await request('leaderboard?period=all')).json();
  assert.deepEqual(removed.rows, []);
  assert.equal((await request('finish', 'a', signed)).status, 409);

  await db.exec(`insert into auth.users(id) select gen_random_uuid() from generate_series(1, 20);
    insert into word_soup.players(id, username, registered)
      select id, word_soup.guest_name(id), false from auth.users where id not in (select id from word_soup.players)
        and id not in (select player_id from word_soup.admins);
    insert into word_soup.runs(player_id, day, seed, rules, status, score)
      select id, (now() at time zone 'America/New_York')::date - d, 1, 1001, 'verified',
        row_number() over (partition by d order by id) * 50
      from word_soup.players cross join generate_series(1, 3) d where username like 'guest_%'
        and registered = false;
    select word_soup.maintenance();`);
  const skill = await (await request('leaderboard?period=skill')).json();
  assert.equal(skill.rows[0].division, 'Diamond');
  assert.equal(skill.rows[0].value, 100);
  assert.equal(skill.rows.length, 20);
  assert.equal(skill.more, true);
  console.log('Passed deterministic scoring, fraud rejection, database grants, account continuity, rankings, moderation and concurrent retry checks.');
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
