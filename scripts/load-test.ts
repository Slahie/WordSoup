/**
 * Staging load tests for the ranked verifier. Never targets production.
 *
 *   node scripts/run-ts.mjs scripts/load-test.ts provision 60   create tagged test users
 *   node scripts/run-ts.mjs scripts/load-test.ts s1             sequential cold/warm calibration
 *   node scripts/run-ts.mjs scripts/load-test.ts s2             concurrent finish bursts
 *   node scripts/run-ts.mjs scripts/load-test.ts cleanup        delete every test user (cascades)
 *
 * Calls the Supabase verifier directly with the proxy secret, bypassing Cloudflare Access. Each test
 * user sends its own synthetic x-wordsoup-client, so per-IP limits behave as for distinct players.
 * Users are created with the admin API and signed in through a magic-link hash, so no CAPTCHA or
 * anonymous sign-up limit applies. State and results go to ignored files under .qa/load/.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { Dictionary } from '../src/game/dictionary';
import { RANKED_VERSION, RankedInput } from '../src/game/ranked';
import { GameSession } from '../src/game/session';

const [command = 'help', ...args] = process.argv.slice(2);
const config = parseEnv(readFileSync('.env.deploy-staging.local', 'utf8'));
const secrets = parseEnv(readFileSync('.env.verifier-staging.local', 'utf8'));
const ref = config.SUPABASE_PROJECT_REF!;
assert.ok(ref && config.VITE_SUPABASE_PUBLIC_KEY && secrets.WORDSOUP_PROXY_SECRET, 'Staging configuration is incomplete.');
if (existsSync('.env.deploy-production.local')) {
  const production = parseEnv(readFileSync('.env.deploy-production.local', 'utf8'));
  assert.notEqual(production.SUPABASE_PROJECT_REF, ref, 'Refusing to load-test the production project.');
}
const supabase = `https://${ref}.supabase.co`;
const verifier = `${supabase}/functions/v1/wordsoup`;
const publicKey = config.VITE_SUPABASE_PUBLIC_KEY!;
/**
 * WORDSOUP_LOAD_BASE=http://127.0.0.1:8788 sends API calls through a local `wrangler pages dev` instead
 * (as a browser would: same-origin /api, no proxy secret). Every user then shares one per-IP bucket.
 */
const pagesBase = process.env.WORDSOUP_LOAD_BASE?.replace(/\/$/, '');
if (pagesBase) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(pagesBase).hostname), 'WORDSOUP_LOAD_BASE must be a local wrangler server.');
const STATE = '.qa/load';
const USERS = `${STATE}/users.local.json`;
const EMAIL_PREFIX = 'wsload-';
mkdirSync(STATE, { recursive: true });

interface User { id: string; email: string; token: string; refresh?: string; client: string }
interface Ticket { user: number; id: string; seed: number; route: 'finish' | 'bonusfinish' }
interface Sample { route: string; status: number; code?: string; ms: number; at: number }

// ---------- HTTP ----------

async function serviceHeaders(): Promise<Record<string, string>> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys?reveal=true`, {
    headers: { Authorization: `Bearer ${config.SUPABASE_ACCESS_TOKEN}` }, signal: AbortSignal.timeout(15_000),
  });
  assert.ok(res.ok, `Management API key lookup failed: ${res.status}`);
  const keys = await res.json() as { name?: string; type?: string; api_key?: string }[];
  const legacy = keys.find((k) => k.name === 'service_role' && k.api_key);
  const secret = keys.find((k) => k.type === 'secret' && k.api_key);
  const key = (legacy ?? secret)?.api_key;
  assert.ok(key, 'No service key is visible to this access token.');
  return { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

async function call(user: User, path: string, body?: object): Promise<Sample & { value: any }> {
  const route = path.split('?')[0];
  const at = Date.now();
  const t0 = performance.now();
  try {
    const res = await fetch(pagesBase ? `${pagesBase}/api/${path}` : `${verifier}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: pagesBase
        ? { Authorization: `Bearer ${user.token}`, Origin: pagesBase, 'Content-Type': 'application/json' }
        : {
          apikey: publicKey, Authorization: `Bearer ${user.token}`, 'x-wordsoup-proxy': secrets.WORDSOUP_PROXY_SECRET!,
          'x-wordsoup-client': user.client, 'Content-Type': 'application/json',
        },
      body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    const value = await res.json().catch(() => null);
    return { route, status: res.status, code: value?.code, ms: performance.now() - t0, at, value };
  } catch (error) {
    return { route, status: 0, code: (error as Error).name, ms: performance.now() - t0, at, value: null };
  }
}

async function pool<T, R>(items: T[], width: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// ---------- reporting ----------

const pct = (sorted: number[], p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : NaN;
function summarize(label: string, samples: Sample[], wallMs?: number) {
  const ok = samples.filter((s) => s.status === 200);
  const ms = ok.map((s) => s.ms).sort((a, b) => a - b);
  const codes: Record<string, number> = {};
  for (const s of samples) if (s.status !== 200) codes[`${s.status}${s.code ? ':' + s.code : ''}`] = (codes[`${s.status}${s.code ? ':' + s.code : ''}`] ?? 0) + 1;
  const row = {
    label, n: samples.length, ok: ok.length,
    p50: Math.round(pct(ms, 0.5)), p95: Math.round(pct(ms, 0.95)), max: Math.round(ms.at(-1) ?? NaN),
    perSec: wallMs ? +(ok.length / (wallMs / 1000)).toFixed(2) : undefined, errors: codes,
  };
  console.log(`${label.padEnd(18)} n=${String(row.n).padStart(3)} ok=${String(row.ok).padStart(3)} p50=${String(row.p50).padStart(6)}ms p95=${String(row.p95).padStart(6)}ms max=${String(row.max).padStart(6)}ms${row.perSec !== undefined ? ` ok/s=${row.perSec}` : ''}${Object.keys(codes).length ? ' ' + JSON.stringify(codes) : ''}`);
  return row;
}
function save(name: string, data: unknown) {
  const file = `${STATE}/${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.local.json`;
  writeFileSync(file, JSON.stringify(data, null, 1));
  console.log(`Saved ${file}`);
}

// ---------- replays ----------

let dictionary: Dictionary | undefined;
const fixtures = new Map<number, number[][]>();
function fixture(seed: number): number[][] {
  const cached = fixtures.get(seed);
  if (cached) return cached;
  dictionary ??= Dictionary.parse(readFileSync('public/data/words-v1.txt', 'utf8'));
  const dict = dictionary;
  const session = new GameSession({ mode: 'daily', seed, dict });
  const input = new RankedInput(session);
  session.start();
  const tiles = session.world.bodies;
  for (const a of tiles) for (const b of tiles) for (const c of tiles) {
    if (a === b || b === c || c === a || !dict.has(a.ch + b.ch + c.ch)) continue;
    if (Math.hypot(a.rx - b.rx, a.ry - b.ry) > 26 || Math.hypot(b.rx - c.rx, b.ry - c.ry) > 26) continue;
    if (!input.press({ x: a.rx, y: a.ry }, false)) continue;
    input.move([{ x: b.rx, y: b.ry }, { x: c.rx, y: c.ry }]);
    if (session.wordStatus() !== 'valid') { input.cancel(); continue; }
    input.step();
    input.release();
    while (session.status === 'playing') input.advance(1 / 60);
    fixtures.set(seed, input.events);
    return input.events;
  }
  throw new Error(`Could not build a replay for seed ${seed}.`);
}

// ---------- users ----------

const loadUsers = (): User[] => existsSync(USERS) ? JSON.parse(readFileSync(USERS, 'utf8')) : [];

async function provision(count: number) {
  const headers = await serviceHeaders();
  const tag = Date.now().toString(36);
  const users = loadUsers();
  const created = await pool(Array.from({ length: count }, (_, i) => i), 5, async (i) => {
    const email = `${EMAIL_PREFIX}${tag}-${i}@example.com`;
    const made = await fetch(`${supabase}/auth/v1/admin/users`, {
      method: 'POST', headers, body: JSON.stringify({ email, email_confirm: true, user_metadata: { wordsoup_load_test: true } }),
    });
    if (!made.ok) throw new Error(`create ${email}: ${made.status} ${await made.text()}`);
    const { id } = await made.json() as { id: string };
    return { id, email, token: '', client: `load-${tag}-${i}` };
  });
  users.push(...created);
  writeFileSync(USERS, JSON.stringify(users, null, 1));
  await signIn(users, headers);
  console.log(`Provisioned ${count} users (${users.length} total).`);
}

/**
 * New users verify a magic-link hash once, which skips the CAPTCHA and sign-up limit. Auth allows
 * about 30 verifications per 5 minutes per IP, so those are spaced out. Later runs use the stored
 * refresh token, which has a far higher limit. Access tokens last about an hour.
 */
async function signIn(users: User[], headers?: Record<string, string>) {
  const persist = () => writeFileSync(USERS, JSON.stringify(users, null, 1));
  const apply = (user: User, session: { access_token: string; refresh_token: string }) => {
    user.token = session.access_token;
    user.refresh = session.refresh_token;
  };
  // Refresh only sessions near expiry: Auth also rate-limits refreshes per IP.
  const expires = (u: User) => { try { return JSON.parse(Buffer.from(u.token.split('.')[1], 'base64url').toString()).exp * 1000; } catch { return 0; } };
  await pool(users.filter((u) => u.refresh && expires(u) < Date.now() + 20 * 60_000), 3, async (user) => {
    for (;;) {
      const res = await fetch(`${supabase}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST', headers: { apikey: publicKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: user.refresh }),
      });
      if (res.status === 429) { await res.body?.cancel(); await delay(30_000); continue; }
      if (res.ok) apply(user, await res.json());
      else { console.warn(`refresh ${user.email}: ${res.status}; verifying again`); user.refresh = undefined; }
      break;
    }
  });
  persist();
  const fresh = users.filter((u) => !u.refresh);
  if (fresh.length) console.log(`Verifying ${fresh.length} new sessions (about ${Math.ceil(fresh.length * 10.5 / 60)} min)…`);
  for (const user of fresh) {
    headers ??= await serviceHeaders();
    for (;;) {
      const link = await fetch(`${supabase}/auth/v1/admin/generate_link`, {
        method: 'POST', headers, body: JSON.stringify({ type: 'magiclink', email: user.email }),
      });
      if (!link.ok) throw new Error(`link ${user.email}: ${link.status} ${await link.text()}`);
      const linkBody = await link.json() as { hashed_token?: string; properties?: { hashed_token?: string } };
      const tokenHash = linkBody.properties?.hashed_token ?? linkBody.hashed_token;
      assert.ok(tokenHash, 'generate_link returned no hashed token.');
      const verified = await fetch(`${supabase}/auth/v1/verify`, {
        method: 'POST', headers: { apikey: publicKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'email', token_hash: tokenHash }),
      });
      if (verified.status === 429) { await verified.body?.cancel(); await delay(30_000); continue; }
      if (!verified.ok) throw new Error(`verify ${user.email}: ${verified.status} ${await verified.text()}`);
      apply(user, await verified.json());
      persist();
      break;
    }
    if (user !== fresh.at(-1)) await delay(10_500);
  }
}

async function cleanup() {
  const headers = await serviceHeaders();
  const ids = new Set(loadUsers().map((u) => u.id));
  for (let page = 1; ; page++) {
    const res = await fetch(`${supabase}/auth/v1/admin/users?page=${page}&per_page=500`, { headers });
    assert.ok(res.ok, `list users: ${res.status}`);
    const { users } = await res.json() as { users: { id: string; email?: string }[] };
    for (const u of users) if (u.email?.startsWith(EMAIL_PREFIX)) ids.add(u.id);
    if (users.length < 500) break;
  }
  let removed = 0;
  await pool([...ids], 5, async (id) => {
    const res = await fetch(`${supabase}/auth/v1/admin/users/${id}`, { method: 'DELETE', headers });
    if (res.ok || res.status === 404) removed++;
    else console.warn(`delete ${id}: ${res.status}`);
  });
  writeFileSync(USERS, '[]');
  console.log(`Deleted ${removed} of ${ids.size} test users. Player data cascades with them.`);
}

// ---------- tickets ----------

/** Null when the deployed verifier predates bonus bowls: then only the one daily ticket per user exists. */
async function versusSeed(host: User): Promise<{ seed: number; sig: string } | null> {
  const r = await call(host, 'bonus', { version: RANKED_VERSION, kind: 'versus', source: 'direct' });
  if (r.status === 404) { console.log('The deployed verifier has no bonus route: using daily tickets only.'); return null; }
  assert.equal(r.status, 200, `versus host: ${r.status} ${r.code}`);
  return { seed: r.value.seed, sig: r.value.sig };
}

async function issue(users: User[], which: number[], perUser: { daily: boolean; versus: number }, match: { seed: number; sig: string } | null) {
  const jobs: { user: number; kind: 'daily' | 'versus' }[] = [];
  for (const u of which) {
    if (perUser.daily) jobs.push({ user: u, kind: 'daily' });
    for (let k = 0; match && k < perUser.versus; k++) jobs.push({ user: u, kind: 'versus' });
  }
  const samples: Sample[] = [];
  const tickets: Ticket[] = [];
  const t0 = performance.now();
  await pool(jobs, 8, async (job) => {
    const user = users[job.user];
    const r = job.kind === 'daily'
      ? await call(user, 'start', { version: RANKED_VERSION, source: 'direct' })
      : await call(user, 'bonus', { version: RANKED_VERSION, kind: 'versus', seed: match!.seed, sig: match!.sig, source: 'direct' });
    samples.push(r);
    if (r.status === 200 && r.value?.id) {
      tickets.push({ user: job.user, id: r.value.id, seed: r.value.seed, route: job.kind === 'daily' ? 'finish' : 'bonusfinish' });
    }
  });
  const wall = performance.now() - t0;
  summarize('issue start', samples.filter((s) => s.route === 'start'), wall);
  summarize('issue bonus', samples.filter((s) => s.route === 'bonus'), wall);
  return { tickets, samples, issuedAt: Date.now() };
}

const finishBody = (t: Ticket) => ({ id: t.id, version: RANKED_VERSION, events: fixture(t.seed) });

// ---------- scenarios ----------

/** Sequential: request overhead (profile), then one finish at a time. The first finish may land on a cold isolate. */
async function s1() {
  const users = loadUsers();
  assert.ok(users.length >= 12, 'Provision at least 12 users first.');
  await signIn(users);
  // Daily tickets: the production ranked path. Users 1-10 spend today's ticket here.
  const which = Array.from({ length: 10 }, (_, i) => i + 1);
  const { tickets, issuedAt } = await issue(users, which, { daily: true, versus: 0 }, null);
  const overhead: Sample[] = [];
  for (const i of which) overhead.push(await call(users[i], 'profile'));
  const waitMs = issuedAt + 92_000 - Date.now();
  console.log(`Waiting ${Math.ceil(waitMs / 1000)} s for the ranked clock…`);
  await delay(Math.max(0, waitMs));
  const finishes: Sample[] = [];
  for (const t of tickets) {
    const r = await call(users[t.user], t.route, finishBody(t));
    finishes.push(r);
    console.log(`  finish ${finishes.length}: ${r.status}${r.code ? ' ' + r.code : ''} ${Math.round(r.ms)} ms`);
  }
  const rows = [summarize('profile (no CPU)', overhead), summarize('finish seq', finishes), summarize('finish warm', finishes.slice(1))];
  save('s1', { rows, overhead, finishes });
}

/** Concurrent bursts: pre-issue every ticket, wait out the clock, then fire waves of rising width. */
async function s2() {
  const users = loadUsers();
  assert.ok(users.length >= 20, 'Provision more users first.');
  const levels = (args[0] ?? '1,2,4,8,16,32,64,128').split(',').map(Number);
  const waves = Number(args[1] ?? 2);
  await signIn(users);
  const match = await versusSeed(users[0]);
  const which = users.map((_, i) => i).filter((i) => i > 10);
  const issued = await issue(users, which, { daily: true, versus: match ? 9 : 0 }, match);
  const tickets = issued.tickets;
  for (const t of tickets) fixture(t.seed);
  const needed = levels.reduce((sum, c) => sum + c * waves, 0);
  console.log(`Issued ${tickets.length} tickets for ${needed} planned finishes.`);
  const waitMs = issued.issuedAt + 92_000 - Date.now();
  console.log(`Waiting ${Math.ceil(waitMs / 1000)} s for the ranked clock…`);
  await delay(Math.max(0, waitMs));

  // Spread each wave across users: the verifier allows 8 finishes per user per minute.
  const recent = new Map<number, number[]>();
  const queue = [...tickets];
  function take(count: number): Ticket[] {
    const now = Date.now();
    const chosen: Ticket[] = [];
    const used = new Map<number, number>();
    for (let i = 0; i < queue.length && chosen.length < count; i++) {
      const t = queue[i];
      const hits = (recent.get(t.user) ?? []).filter((at) => now - at < 61_000).length + (used.get(t.user) ?? 0);
      if (hits >= 6) continue;
      used.set(t.user, (used.get(t.user) ?? 0) + 1);
      chosen.push(t);
      queue.splice(i--, 1);
    }
    for (const t of chosen) recent.set(t.user, [...(recent.get(t.user) ?? []), now]);
    return chosen;
  }

  const rows = [];
  const all: (Sample & { level: number; wave: number })[] = [];
  for (const level of levels) {
    const samples: Sample[] = [];
    let wallTotal = 0;
    for (let w = 0; w < waves; w++) {
      const batch = take(level);
      if (batch.length < level) { console.log(`Only ${batch.length} tickets free for width ${level}; stopping.`); break; }
      const t0 = performance.now();
      const results = await Promise.all(batch.map((t) => call(users[t.user], t.route, finishBody(t))));
      wallTotal += performance.now() - t0;
      samples.push(...results);
      all.push(...results.map((r) => ({ ...r, value: undefined, level, wave: w })));
      await delay(3_000);
    }
    if (!samples.length) break;
    const row = summarize(`burst x${level}`, samples, wallTotal);
    rows.push(row);
    const failures = samples.filter((s) => s.status !== 200 && s.status !== 429).length;
    if (failures / samples.length > 0.1 || row.p95 > 20_000) { console.log('Stopping: errors above 10% or p95 above 20 s.'); break; }
  }
  save('s2', { levels, waves, tickets: tickets.length, rows, samples: all });
}

/**
 * Threshold and recovery: for each width, fire that many finishes from the newest users together with
 * as many cheap profile reads, then retry every failed finish one at a time after the 15 s claim lock.
 */
async function s3() {
  const users = loadUsers();
  const widths = (args[0] ?? '5,6,8').split(',').map(Number);
  const total = widths.reduce((a, b) => a + b, 0);
  assert.ok(users.length >= total + 11, 'Provision more users first.');
  await signIn(users);
  const which = users.map((_, i) => i).slice(-total);
  const { tickets, issuedAt } = await issue(users, which, { daily: true, versus: 0 }, null);
  assert.equal(tickets.length, total, 'The newest users must not have played today.');
  for (const t of tickets) fixture(t.seed);
  const waitMs = issuedAt + 92_000 - Date.now();
  console.log(`Waiting ${Math.ceil(waitMs / 1000)} s for the ranked clock…`);
  await delay(Math.max(0, waitMs));
  const rows = [];
  const record: unknown[] = [];
  let cursor = 0;
  for (const width of widths) {
    const batch = tickets.slice(cursor, cursor += width);
    const readers = Array.from({ length: width }, (_, i) => users[1 + (i % 10)]);
    const [finishes, reads] = await Promise.all([
      Promise.all(batch.map((t) => call(users[t.user], t.route, finishBody(t)))),
      Promise.all(readers.map(async (u, i) => { await delay(150 + i * 60); return call(u, 'profile'); })),
    ]);
    rows.push(summarize(`finish x${width}`, finishes), summarize(`  profile alongside`, reads));
    const failed = batch.filter((_, i) => finishes[i].status !== 200);
    const retries: Sample[] = [];
    if (failed.length) {
      await delay(16_000);
      for (const t of failed) retries.push(await call(users[t.user], t.route, finishBody(t)));
      rows.push(summarize(`  retry one by one`, retries));
    }
    record.push({ width, finishes: finishes.map(({ value, ...s }) => s), reads: reads.map(({ value, ...s }) => s), retries: retries.map(({ value, ...s }) => s) });
    await delay(5_000);
  }
  save('s3', { widths, rows, record });
}

switch (command) {
  case 's3': await s3(); break;
  case 'provision': await provision(Number(args[0] ?? 60)); break;
  case 'signin': await signIn(loadUsers()); console.log('Refreshed sessions.'); break;
  case 's1': await s1(); break;
  case 's2': await s2(); break;
  case 'cleanup': await cleanup(); break;
  default: console.log('Commands: provision [n] | signin | s1 | s2 [levels] [waves] | s3 [widths] | cleanup');
}
