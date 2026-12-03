import blockedNames from '../../scripts/blocklist.txt';
import { makeApi } from '../../server/api';
import { easternDateKey } from '../../src/game/daily';
import { DICTIONARY_FILE } from '../../src/game/rules';

interface Env {
  WORDSOUP_SUPABASE_URL?: string;
  WORDSOUP_PUBLIC_KEY?: string;
  WORDSOUP_PROXY_SECRET?: string;
  /**
   * Direct mode: with both secrets set, this Function verifies replays itself instead of forwarding to
   * the Supabase verifier. Requires Workers Paid (a replay needs ~0.5 s of CPU; Free allows 10 ms).
   * The seed secret must equal the verifier's, or the daily board changes.
   */
  WORDSOUP_SERVICE_KEY?: string;
  WORDSOUP_SEED_SECRET?: string;
  ASSETS?: { fetch(input: Request | string | URL): Promise<Response> };
}

const routes = new Set(['leaderboard', 'profile', 'admin', 'start', 'finish', 'bonus', 'bonusfinish', 'around', 'username', 'moderate', 'error', 'share-run', 'watch']);
const error = (status: number, code: string, message: string) => Response.json({ code, error: message }, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

// One handler per isolate keeps the parsed dictionary between requests.
let direct: { key: string; handle: (request: Request) => Promise<Response> } | undefined;
function directHandler(env: Env, origin: string) {
  const key = `${env.WORDSOUP_SUPABASE_URL}|${env.WORDSOUP_PUBLIC_KEY}|${env.WORDSOUP_SERVICE_KEY}|${env.WORDSOUP_SEED_SECRET}`;
  if (direct?.key !== key) {
    const assets = env.ASSETS;
    direct = { key, handle: makeApi({
      url: env.WORDSOUP_SUPABASE_URL!, publicKey: env.WORDSOUP_PUBLIC_KEY!,
      serviceKey: env.WORDSOUP_SERVICE_KEY!, seedSecret: env.WORDSOUP_SEED_SECRET!, blockedNames,
      // The dictionary ships with the same deployment as the client, so both always match.
      words: async () => {
        const res = await (assets ? assets.fetch(new URL(`/${DICTIONARY_FILE}`, origin)) : fetch(new URL(`/${DICTIONARY_FILE}`, origin)));
        if (!res.ok) throw new Error(`Dictionary unavailable: ${res.status}`);
        return res.text();
      },
    }, (input, init) => fetch(input, init)) };
  }
  return direct.handle;
}

export async function onRequest({ request, env, waitUntil }: {
  request: Request; env: Env; waitUntil: (promise: Promise<unknown>) => void;
}): Promise<Response> {
  const url = new URL(request.url);
  const route = url.pathname.split('/').at(-1) ?? '';
  if (url.pathname !== `/api/${route}` || !routes.has(route)) return error(404, 'missing', 'Route unavailable.');
  const origin = request.headers.get('Origin');
  if (request.method !== 'GET' && origin !== url.origin) return error(403, 'origin', 'Request origin is not allowed.');
  if (Number(request.headers.get('content-length')) > 1_200_000) return error(413, 'size', 'Request is too large.');
  const directMode = Boolean(env.WORDSOUP_SERVICE_KEY && env.WORDSOUP_SEED_SECRET);
  if (!env.WORDSOUP_SUPABASE_URL || !env.WORDSOUP_PUBLIC_KEY || (!directMode && !env.WORDSOUP_PROXY_SECRET)) {
    return error(503, 'unconfigured', 'Online play is unavailable.');
  }

  const publicBoard = route === 'leaderboard' && request.method === 'GET';
  const cache = (globalThis.caches as CacheStorage & { default?: Cache } | undefined)?.default;
  const cacheUrl = new URL(url.origin + url.pathname);
  if (publicBoard) {
    const period = url.searchParams.get('period') ?? 'daily';
    const page = Number(url.searchParams.get('page') ?? 0);
    if (!['daily', 'weekly', 'all', 'skill', 'points'].includes(period) || !Number.isInteger(page) || page < 0 || page > 24) {
      return error(400, 'params', 'Invalid leaderboard page.');
    }
    cacheUrl.searchParams.set('period', period);
    cacheUrl.searchParams.set('page', String(page));
    // Keyed by Eastern day so yesterday's daily and weekly boards stop being served right at midnight.
    cacheUrl.searchParams.set('day', easternDateKey());
    const hit = await cache?.match(cacheUrl.href);
    if (hit) return hit;
  }
  const upstream = new URL(`/functions/v1/wordsoup/${route}`, env.WORDSOUP_SUPABASE_URL);
  upstream.search = publicBoard ? cacheUrl.search : url.search;
  const headers = new Headers({
    apikey: env.WORDSOUP_PUBLIC_KEY,
    'x-wordsoup-client': request.headers.get('CF-Connecting-IP') ?? 'local',
  });
  if (!directMode) headers.set('x-wordsoup-proxy', env.WORDSOUP_PROXY_SECRET!);
  for (const name of ['authorization', 'content-type']) {
    const value = request.headers.get(name);
    if (value && (name !== 'authorization' || !publicBoard)) headers.set(name, value);
  }
  try {
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const res = directMode
      ? await directHandler(env, url.origin)(new Request(upstream, {
        method: request.method, headers, body: hasBody ? request.body : undefined, duplex: 'half',
      } as RequestInit))
      : await fetch(upstream, {
        method: request.method, headers, body: request.body, redirect: 'manual', signal: AbortSignal.timeout(22_000),
      });
    const allowedStatus = res.ok || (res.status >= 400 && res.status < 500);
    if (!allowedStatus || !res.headers.get('content-type')?.includes('application/json')) {
      return error(503, 'unavailable', 'Online services are temporarily unavailable.');
    }
    const output = new Response(res.body, {
      status: res.status, headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex',
        'Cache-Control': publicBoard && res.ok ? 'public, max-age=30, s-maxage=60' : 'no-store',
      },
    });
    if (publicBoard && res.ok && cache) waitUntil(cache.put(cacheUrl.href, output.clone()).catch(() => {}));
    return output;
  } catch {
    return error(503, 'unavailable', 'Online services are temporarily unavailable.');
  }
}
