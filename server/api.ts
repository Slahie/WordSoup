import { easternDateKey, previousDateKey as previousDay } from '../src/game/daily';
import { Dictionary } from '../src/game/dictionary';
import { InvalidReplay, RANKED_VERSION as VERSION, replayRanked, validateReplay } from '../src/game/ranked';
import { RULES_VERSION } from '../src/game/rules';
import { cleanUpgrades } from '../src/game/upgrades';

export interface ApiConfig {
  url: string;
  publicKey: string;
  serviceKey: string;
  /**
   * Required on the Supabase verifier, which is reachable from the internet. The Pages Function leaves it
   * out when it runs this handler in-process, because it only ever calls the handler itself.
   */
  proxySecret?: string;
  seedSecret: string;
  /** The dictionary text, or a loader for it (read once per isolate, on the first verification). */
  words: string | (() => Promise<string>);
  blockedNames: string;
}

type Identity = { id: string; is_anonymous?: boolean };
type Clip = { published: boolean; mime: 'video/mp4' | 'video/webm' };
const clipBucket = 'run-clips';
const MAX_BODY = 1_200_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const encode = (value: string) => new TextEncoder().encode(value);
const hex = (value: ArrayBuffer) => Array.from(new Uint8Array(value), (b) => b.toString(16).padStart(2, '0')).join('');
/** 'internal' comes from a browser an administrator has used; it keeps that account out of the stats. */
const sources = new Set(['direct', 'search', 'social', 'referral', 'internal']);
const errorCodes = new Set(['dictionary', 'replay_send', 'ranked_start', 'game_runtime']);
/** How a ranked bowl can stop counting before it ends (mirrors ws_left). */
const leaveReasons = new Set(['quit', 'paused', 'hidden', 'closed']);
const buyErrors: Record<string, [number, string]> = {
  poor: [409, 'You need more croutons for that upgrade.'],
  unknown: [400, 'Choose an upgrade.'],
};
/** Point-earning extra bowls per player per day, for each kind. */
export const BONUS_CAP = 10;
const readRoutes = ['profile', 'admin', 'around'];
const writeRoutes = ['start', 'finish', 'bonus', 'bonusfinish', 'username', 'moderate', 'error', 'share-run', 'buy', 'left'];
/** Every route this API serves. The Pages Function forwards these and nothing else, so a new route needs no second list. */
export const ROUTES: ReadonlySet<string> = new Set(['leaderboard', 'watch', ...readRoutes, ...writeRoutes]);
const periods = ['daily', 'weekly', 'all', 'skill', 'points'];

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function response(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  } });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'type', 'JSON is required.');
  }
  if (Number(request.headers.get('content-length')) > MAX_BODY) throw new HttpError(413, 'size', 'Request is too large.');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'body', 'A request body is required.');
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BODY) {
      await reader.cancel();
      throw new HttpError(413, 'size', 'Request is too large.');
    }
    chunks.push(decoder.decode(value, { stream: true }));
  }
  chunks.push(decoder.decode());
  try {
    const parsed: unknown = JSON.parse(chunks.join(''));
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Malformed JSON is handled using the same response as a non-object body.
  }
  throw new HttpError(400, 'body', 'Invalid JSON object.');
}

export function makeApi(config: ApiConfig, requestUpstream = fetch) {
  const url = config.url.replace(/\/$/, '');
  const service = { apikey: config.serviceKey, Authorization: `Bearer ${config.serviceKey}` };
  const seedKey = crypto.subtle.importKey('raw', encode(config.seedSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const blocked = config.blockedNames.split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line && !line.startsWith('#'));
  let dictionary: Promise<Dictionary> | undefined;
  const loadDictionary = () => dictionary ??= (async () => Dictionary.parse(
    typeof config.words === 'string' ? config.words : await config.words(),
  ))().catch((error) => { dictionary = undefined; throw error; });

  async function sign(value: string): Promise<ArrayBuffer> {
    return crypto.subtle.sign('HMAC', await seedKey, encode(value));
  }

  async function rpc<T>(name: string, params: object): Promise<T> {
    const res = await requestUpstream(`${url}/rest/v1/rpc/ws_${name}`, {
      method: 'POST', headers: { ...service, 'Content-Type': 'application/json' },
      body: JSON.stringify(params), signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new HttpError(503, 'database', 'Online play is temporarily unavailable.');
    const data = await res.text();
    return (data ? JSON.parse(data) : null) as T;
  }

  async function identity(request: Request): Promise<Identity> {
    const token = request.headers.get('authorization');
    if (!token || !/^Bearer [A-Za-z0-9._-]{15,8192}$/.test(token)) throw new HttpError(401, 'sign_in', 'Sign in again to continue.');
    const res = await requestUpstream(`${url}/auth/v1/user`, {
      headers: { apikey: config.publicKey, Authorization: token },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status >= 500 || res.status === 429) throw new HttpError(503, 'auth', 'Sign-in is temporarily unavailable.');
    if (!res.ok) throw new HttpError(401, 'sign_in', 'Sign in again to continue.');
    const user = await res.json() as Identity;
    if (!uuid.test(user.id)) throw new HttpError(401, 'sign_in', 'Sign in again to continue.');
    return user;
  }

  async function versusSig(d: string, seed: number): Promise<string> {
    return hex(await sign(`versus:${d}:${seed}`)).slice(0, 32);
  }

  async function limit(bucket: string, seconds: number, hits: number): Promise<void> {
    if (!await rpc<boolean>('rate', { p_bucket: bucket, p_window: seconds, p_max: hits })) {
      throw new HttpError(429, 'rate', 'Too many requests. Try again shortly.');
    }
  }

  async function storage(path: string, method = 'GET', body?: object, range?: string): Promise<Response> {
    return requestUpstream(`${url}/storage/v1/object${path}`, {
      method, headers: {
        ...service, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(range ? { Range: range } : {}),
      },
      // Workers reject redirect: 'error'. A 3xx is never ok or 206, so every caller treats it as a failure.
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(4500), redirect: 'manual',
    });
  }

  async function shareRun(body: Record<string, unknown>, owner: string): Promise<Response> {
    if (typeof body.id !== 'string' || !uuid.test(body.id)) throw new HttpError(400, 'clip_id', 'Invalid video ID.');
    const id = body.id.toLowerCase();
    const params = { p_id: id, p_owner: owner };
    if (body.action === 'reserve') {
      if (body.mime !== 'video/mp4' && body.mime !== 'video/webm') {
        throw new HttpError(400, 'clip_type', 'Choose an MP4 or WebM video.');
      }
      const expired = await rpc<string[]>('clip_expired', {});
      if (expired.length) {
        const removed = await storage(`/${clipBucket}`, 'DELETE', { prefixes: expired });
        if (removed.ok) await rpc('clip_purge', { p_ids: expired });
      }
      const clip = await rpc<Clip | null>('clip_reserve', { ...params, p_mime: body.mime });
      if (!clip) throw new HttpError(429, 'clip_limit', 'Watch links are at their limit. You can still share or save your video.');
      return response(clip);
    }
    if (body.action !== 'publish') throw new HttpError(400, 'clip_action', 'Invalid share action.');
    const clip = await rpc<Clip | null>('clip_pending', params);
    if (!clip) throw new HttpError(404, 'clip_missing', 'This upload expired. You can still save your video.');
    if (!clip.published) {
      const sample = await storage(`/authenticated/${clipBucket}/${id}`, 'GET', undefined, 'bytes=0-11');
      if (sample.status !== 206) {
        await sample.body?.cancel();
        throw new HttpError(400, 'clip_upload', 'The video upload is incomplete. Try again.');
      }
      const bytes = new Uint8Array(await sample.arrayBuffer());
      const valid = clip.mime === 'video/mp4'
        ? String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp'
        : bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
      if (!valid || !await rpc<boolean>('clip_publish', params)) {
        throw new HttpError(400, 'clip_upload', 'The uploaded video could not be opened.');
      }
    }
    return response({ path: `/watch/?v=${id}` });
  }

  return async (request: Request): Promise<Response> => {
    if (config.proxySecret !== undefined && request.headers.get('x-wordsoup-proxy') !== config.proxySecret) return response({ code: 'missing', error: 'Route unavailable.' }, 404);
    const parsed = new URL(request.url);
    const route = parsed.pathname.split('/').filter(Boolean).at(-1);
    const day = easternDateKey();
    const ip = request.headers.get('x-wordsoup-client')?.slice(0, 64) ?? 'unknown';
    try {
      if (route === 'watch' && request.method === 'GET') {
        const id = parsed.searchParams.get('id');
        if (!id || !uuid.test(id)) throw new HttpError(404, 'clip_missing', 'This watch link is unavailable.');
        const ipBucket = hex(await sign(`ip:${day}:${ip}`)).slice(0, 32);
        await limit(`ip:watch:${ipBucket}`, 60, 60);
        const expiresIn = await rpc<number | null>('clip_watch', { p_id: id });
        if (!expiresIn) throw new HttpError(404, 'clip_missing', 'This watch link is unavailable or expired.');
        const signed = await storage(`/sign/${clipBucket}/${id.toLowerCase()}`, 'POST', { expiresIn });
        if (!signed.ok) throw new HttpError(404, 'clip_missing', 'This video is unavailable.');
        const { signedURL } = await signed.json() as { signedURL?: string };
        if (!signedURL?.startsWith(`/object/sign/${clipBucket}/${id.toLowerCase()}?token=`)) {
          throw new HttpError(503, 'clip_storage', 'Video playback is temporarily unavailable.');
        }
        return response({ url: `${url}/storage/v1${signedURL}` });
      }
      if (route === 'leaderboard' && request.method === 'GET') {
        const period = parsed.searchParams.get('period') ?? 'daily';
        const page = Number(parsed.searchParams.get('page') ?? 0);
        if (!periods.includes(period) || !Number.isSafeInteger(page) || page < 0 || page > 24) {
          throw new HttpError(400, 'params', 'Invalid leaderboard page.');
        }
        const board = await rpc<object>('leaderboard', { p_period: period, p_day: day, p_offset: page * 20, p_limit: 20 });
        return Response.json(board, { headers: { 'Cache-Control': 'public, max-age=30, s-maxage=60' } });
      }

      const isRead = readRoutes.includes(route ?? '') && request.method === 'GET';
      const isWrite = writeRoutes.includes(route ?? '') && request.method === 'POST';
      if (!isRead && !isWrite) throw new HttpError(404, 'missing', 'Route unavailable.');

      const ipBucket = hex(await sign(`ip:${day}:${ip}`)).slice(0, 32);
      await limit(`ip:${route}:${ipBucket}`, 60, route === 'start' ? 30 : 90);
      const user = await identity(request);
      await limit(`user:${route}:${user.id}`, 60, route === 'finish' || route === 'bonusfinish' ? 8 : 20);
      const player = { p_player: user.id, p_registered: !user.is_anonymous, p_day: day };

      if (route === 'profile') {
        const offset = Number(parsed.searchParams.get('offset') ?? 0);
        if (!Number.isInteger(offset) || offset < 0 || offset > 1000) throw new HttpError(400, 'params', 'Invalid history page.');
        const [profile, kitchen] = await Promise.all([
          rpc<object>('profile', { ...player, p_source: 'direct', p_offset: offset }),
          rpc<object>('kitchen', { p_player: user.id }),
        ]);
        return response({ ...profile, kitchen });
      }
      if (route === 'around') {
        const period = parsed.searchParams.get('period');
        if (period !== 'daily' && period !== 'points') throw new HttpError(400, 'params', 'Invalid leaderboard.');
        return response(await rpc('around', { p_player: user.id, p_day: day, p_period: period }));
      }
      if (route === 'admin') {
        const admin = await rpc<object | null>('admin', { p_actor: user.id, p_day: day });
        if (!admin) throw new HttpError(403, 'forbidden', 'Administrators only.');
        return response({ ...admin, unfinished: await rpc('unfinished', { p_day: day }) });
      }
      const body = await readBody(request);
      if (route === 'share-run') return await shareRun(body, user.id);
      if (route === 'start') {
        if (body.version !== VERSION) throw new HttpError(409, 'version', 'Reload Word Soup before playing ranked.');
        const seed = new DataView(await sign(`daily:${day}:${RULES_VERSION}`)).getUint32(0);
        const source = typeof body.source === 'string' && sources.has(body.source) ? body.source : 'direct';
        // The client resends the same key when a start response was lost; it gets the same unplayed ticket back.
        const key = typeof body.key === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(body.key) ? body.key : null;
        const ticket = await rpc('start', { ...player, p_seed: seed, p_rules: VERSION, p_source: source, p_key: key });
        if (!ticket) throw new HttpError(409, 'attempt', 'Today’s ranked bowl has already been started.');
        return response(ticket);
      }
      if (route === 'bonus') {
        if (body.version !== VERSION) throw new HttpError(409, 'version', 'Reload Word Soup to keep earning points.');
        const kind = body.kind === 'versus' ? 'versus' : body.kind === 'practice' ? 'practice' : null;
        if (!kind) throw new HttpError(400, 'params', 'Choose a bowl type.');
        let seed: number;
        let sig: string | undefined;
        if (kind === 'versus' && body.seed !== undefined) {
          // A 1v1 guest plays the host's bowl, which must carry the server's signature.
          seed = Number(body.seed);
          if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || typeof body.sig !== 'string' ||
              !(await Promise.all([day, previousDay(day)].map(async (d) => body.sig === await versusSig(d, seed)))).some(Boolean)) {
            throw new HttpError(400, 'seed', 'This match bowl could not be confirmed.');
          }
          sig = body.sig;
        } else {
          seed = crypto.getRandomValues(new Uint32Array(1))[0];
          if (kind === 'versus') sig = await versusSig(day, seed);
        }
        const source = typeof body.source === 'string' && sources.has(body.source) ? body.source : 'direct';
        const run = await rpc<{ status: string; id?: string; remaining: number; upgrades?: unknown } | null>('bonus_start', {
          ...player, p_kind: kind, p_seed: seed, p_rules: VERSION, p_source: source, p_cap: BONUS_CAP,
        });
        if (!run) throw new HttpError(400, 'params', 'Choose a bowl type.');
        // Past the daily allowance the bowl is still served, it just doesn't earn points.
        return response({ id: run.status === 'ok' ? run.id : null, seed, sig, kind, remaining: run.remaining, cap: BONUS_CAP,
          upgrades: cleanUpgrades(run.upgrades) });
      }
      if (route === 'username') {
        const name = typeof body.name === 'string' ? body.name.trim().toLowerCase() : '';
        const words = name.split(/[_0-9]+/);
        if (!/^[a-z0-9_]{3,20}$/.test(name) || name.startsWith('guest') ||
            /^(admin|moderator|support|slahie|wordsoup)/.test(name) ||
            blocked.some((word) => word.length > 3 ? name.replace(/[_0-9]/g, '').includes(word) : words.includes(word))) {
          throw new HttpError(400, 'username', 'Choose a different username using 3–20 letters, numbers, or underscores.');
        }
        await rpc('profile', { ...player, p_source: 'direct', p_offset: 0 });
        if (!await rpc<boolean>('rename', { p_player: user.id, p_name: name })) {
          throw new HttpError(409, 'username', 'That name is taken, or you changed your name within the last day.');
        }
        return response({ username: name });
      }
      if (route === 'moderate') {
        if (typeof body.id !== 'string' || !uuid.test(body.id) || !['clear_flag', 'reset_name', 'remove_result'].includes(String(body.action))) {
          throw new HttpError(400, 'params', 'Choose a result and a moderation action.');
        }
        if (!await rpc('moderate', { p_actor: user.id, p_target: body.id, p_action: body.action })) {
          throw new HttpError(403, 'forbidden', 'Moderation action unavailable.');
        }
        return response({ ok: true });
      }
      if (route === 'buy') {
        const kitchen = await rpc<{ status: string }>('buy', { p_player: user.id, p_upgrade: String(body.upgrade ?? '') });
        const failure = buyErrors[kitchen.status];
        if (failure) throw new HttpError(failure[0], kitchen.status === 'unknown' ? 'params' : 'buy', failure[1]);
        const { status: _, ...state } = kitchen;
        return response(state);
      }
      if (route === 'left') {
        const second = Number(body.second);
        if (typeof body.id !== 'string' || !uuid.test(body.id) || !leaveReasons.has(String(body.reason)) ||
            !Number.isInteger(second) || second < 0 || second > 90) {
          throw new HttpError(400, 'params', 'Invalid report.');
        }
        await rpc('left', { p_player: user.id, p_run: body.id, p_reason: body.reason, p_second: second });
        return response({ ok: true });
      }
      if (route === 'error') {
        if (typeof body.code !== 'string' || !errorCodes.has(body.code)) throw new HttpError(400, 'params', 'Invalid error code.');
        await rpc('error', { p_day: day, p_code: body.code });
        return response({ ok: true });
      }

      if (typeof body.id !== 'string' || !uuid.test(body.id) || body.version !== VERSION || body.automated !== undefined) {
        throw new HttpError(400, 'ticket', 'Invalid ranked submission.');
      }
      // 'finish' verifies the daily ranked run; 'bonusfinish' verifies an extra bowl the same way.
      const table = route === 'bonusfinish' ? 'bonus_' : '';
      const run = await rpc<{ status: string; claim: string; seed: number; result: unknown; upgrades?: unknown }>(`${table}claim`, {
        p_player: user.id, p_run: body.id, p_rules: VERSION,
      });
      if (run.status === 'finished') return response(run.result);
      if (run.status === 'busy') throw new HttpError(409, 'busy', 'This result is already being checked.');
      if (run.status === 'early') throw new HttpError(409, 'early', 'The ranked clock is still running.');
      if (run.status !== 'claimed') throw new HttpError(409, 'closed', 'This ranked ticket can no longer be used.');
      const hash = hex(await crypto.subtle.digest('SHA-256', encode(JSON.stringify(body.events ?? null))));
      let summary;
      try {
        // Extra bowls are replayed with order words and the kitchen upgrades stored when they were issued; the Daily has neither.
        const upgrades = cleanUpgrades(run.upgrades);
        const events = validateReplay(body.events);
        summary = replayRanked(run.seed, await loadDictionary(), events, upgrades, route === 'bonusfinish');
      } catch (error) {
        if (!(error instanceof InvalidReplay)) throw error;
        await rpc(`${table}reject`, { p_run: body.id, p_claim: run.claim, p_hash: hash, p_flag: error.message });
        throw new HttpError(422, 'replay', 'This drag replay could not be verified.');
      }

      const compact = {
        score: summary.score, wordCount: summary.words.length, longest: summary.longest,
        rarest: summary.rarest, maxCombo: summary.maxCombo, goldenFound: summary.goldenFound,
      };
      const rapid = summary.words.filter((word, i, words) => i > 0 && word.t - words[i - 1].t < 0.2).length;
      const result = await rpc(`${table}finish`, {
        p_player: user.id, p_run: body.id, p_claim: run.claim, p_summary: compact, p_hash: hash,
        p_flag: rapid >= 3 ? 'Several words served less than 200 ms apart' : null,
      });
      if (!result) throw new HttpError(409, 'busy', 'Please check the result again.');
      return response(result);
    } catch (error) {
      if (error instanceof HttpError) return response({ code: error.code, error: error.message }, error.status);
      return response({ code: 'unavailable', error: 'Online services are temporarily unavailable.' }, 503);
    }
  };
}
