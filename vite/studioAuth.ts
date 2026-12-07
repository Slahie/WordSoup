import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

// Server-side access control for Soup Studio (dev server and the private
// studio preview build). Public production builds don't contain the studio at
// all; this guards the developer servers, which the existing config exposes
// to the local network for phone playtesting.
//
// Rules, enforced on the server:
//   * Only loopback clients (this machine) with a loopback Host header (blocks
//     LAN devices and DNS-rebinding pages).
//   * Unlocking requires the developer code: a new random one is printed in the
//     terminal at every start. Compared in constant time, rate limited.
//   * A successful unlock sets an HttpOnly, SameSite=Strict session cookie.
//     Every request for studio code requires that cookie, so the Ctrl+Shift+K
//     shortcut alone gets nobody anywhere.

const COOKIE = 'soup_studio';
const SESSION_MS = 12 * 3600 * 1000;
// No 0/o, 1/l/i, 2/z or 5/s: the code is read off the terminal and typed.
const CODE_CHARS = 'abcdefghjkmnpqrtuvwxy346789';
const newCode = () => Array.from({ length: 8 }, (_, i) => (i === 4 ? '-' : '') + CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export interface StudioAuthOptions {
  /** A fixed code, for the browser tests only. */
  key?: string;
  /** URL path prefixes that serve studio code (dev: source modules; preview: built chunks). */
  protect: string[];
}

export function soupStudioAuth(opts: StudioAuthOptions): Plugin {
  const fixed = opts.key?.trim();
  const key = fixed || newCode();
  const keyHash = createHash('sha256').update(key).digest();
  const sessions = new Map<string, number>();
  const attempts: number[] = [];

  const isLoopback = (req: IncomingMessage) => {
    const ip = req.socket.remoteAddress ?? '';
    const host = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    return LOOPBACK.has(ip) && (host === 'localhost' || host === '127.0.0.1' || host === '::1');
  };
  const session = (req: IncomingMessage) => {
    const m = /(?:^|;\s*)soup_studio=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '');
    if (!m) return false;
    const exp = sessions.get(m[1]);
    if (!exp || exp < Date.now()) {
      sessions.delete(m[1]);
      return false;
    }
    return true;
  };
  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let data = '';
      req.on('data', (c: Buffer) => {
        data += c;
        if (data.length > 4096) req.destroy();
      });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });

  const middleware = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = (req.url ?? '').split('?')[0];
    if (url === '/__studio/status') {
      return json(res, 200, { available: true, local: isLoopback(req), unlocked: isLoopback(req) && session(req) });
    }
    if (url === '/__studio/unlock') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
      if (!isLoopback(req)) return json(res, 403, { error: 'Soup Studio only unlocks from this computer (localhost).' });
      const origin = req.headers.origin;
      if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)) return json(res, 403, { error: 'Bad origin' });
      const now = Date.now();
      while (attempts.length && now - attempts[0] > 60_000) attempts.shift();
      if (attempts.length >= 8) return json(res, 429, { error: 'Too many attempts. Wait a minute.' });
      attempts.push(now);
      let given = '';
      try {
        given = String(JSON.parse(await readBody(req)).key ?? '');
      } catch {
        return json(res, 400, { error: 'Bad request' });
      }
      const ok = timingSafeEqual(createHash('sha256').update(fixed ? given.trim() : given.trim().toLowerCase()).digest(), keyHash);
      if (!ok) return json(res, 401, { error: 'Wrong code. Use the newest one in the terminal.' });
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, now + SESSION_MS);
      return json(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` });
    }
    if (url === '/__studio/lock') {
      const m = /(?:^|;\s*)soup_studio=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '');
      if (m) sessions.delete(m[1]);
      return json(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
    }
    const decoded = decodeURIComponent(url);
    if (opts.protect.some((p) => decoded.includes(p))) {
      if (!isLoopback(req) || !session(req)) {
        res.writeHead(403, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        return res.end('Soup Studio is restricted to authenticated developers on this computer.');
      }
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  };

  const announce = (log: (m: string) => void) => {
    log(`\n  🥣 Soup Studio: press Ctrl+Shift+K (⌘+Shift+K) on http://localhost to open it.`);
    log(fixed ? '     Developer code: the SOUP_STUDIO_KEY environment variable' : `
     Developer code:  [1;33m${key}[0m
`);
    log('     Studio access is limited to this computer; LAN devices can only play the public game.\n');
  };

  return {
    name: 'soup-studio-auth',
    configureServer(server: ViteDevServer) {
      server.middlewares.use((req, res, next) => void middleware(req, res, next));
      server.httpServer?.once('listening', () => announce((m) => server.config.logger.info(m)));
    },
    configurePreviewServer(server: PreviewServer) {
      server.middlewares.use((req, res, next) => void middleware(req, res, next));
      server.httpServer?.once('listening', () => announce((m) => server.config.logger.info(m)));
    },
  };
}
