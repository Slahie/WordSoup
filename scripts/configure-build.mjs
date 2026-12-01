import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { loadEnv } from 'vite';

const env = { ...loadEnv('production', process.cwd(), 'VITE_'), ...process.env };
const path = 'dist/_headers';
const publisher = env.VITE_ADS_PUBLISHER ?? '';
const cmp = env.VITE_ADS_CMP_URL ?? '';
if (/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}\/?$/.test(env.VITE_SUPABASE_URL ?? '')) {
  const localOrigin = new URL(env.VITE_SUPABASE_URL).origin;
  const headers = await readFile(path, 'utf8');
  await writeFile(path, headers.replace("connect-src 'self'", `connect-src 'self' ${localOrigin}`));
}
if (env.VITE_ADS_PROVIDER === 'google') {
  const publisherId = publisher.replace(/^ca-/, '');
  if (!/^ca-pub-\d{16}$/.test(publisher) || !new RegExp(`^https://fundingchoicesmessages\\.google\\.com/i/${publisherId}(?:\\?ers=1)?$`).test(cmp)) {
    throw new Error('Google advertising requires its publisher ID and matching certified CMP bootstrap URL.');
  }
  const headers = await readFile(path, 'utf8');
  await writeFile(path, headers
    .replace("script-src 'self' https://challenges.cloudflare.com", "script-src 'self' https://challenges.cloudflare.com https://fundingchoicesmessages.google.com https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.doubleclick.net")
    .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
    .replace("img-src 'self' blob: data:", "img-src 'self' blob: data: https://*.googlesyndication.com https://*.google.com https://*.doubleclick.net")
    .replace("connect-src 'self'", "connect-src 'self' https://*.googlesyndication.com https://*.doubleclick.net https://*.google.com")
    .replace("frame-src https://challenges.cloudflare.com", "frame-src https://challenges.cloudflare.com https://*.googlesyndication.com https://*.doubleclick.net https://*.google.com"));
  await writeFile('dist/ads.txt', `google.com, ${publisherId}, DIRECT, f08c47fec0942fa0\n`);
}
if (env.WORDSOUP_STAGING === 'true') {
  await appendFile(path, '\n/*\n  X-Robots-Tag: noindex, nofollow\n');
  await writeFile('dist/robots.txt', 'User-agent: *\nDisallow: /\n');
}
