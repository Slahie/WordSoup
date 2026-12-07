import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { loadEnv } from 'vite';

const env = { ...loadEnv('production', process.cwd(), 'VITE_'), ...process.env };
const path = 'dist/_headers';
const publisher = env.VITE_ADS_PUBLISHER ?? '';
const cmp = env.VITE_ADS_CMP_URL ?? '';
const authUrl = env.VITE_SUPABASE_URL?.trim() ?? '';
const hostedAuth = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(authUrl);
const loopbackAuth = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}\/?$/.test(authUrl);
if (authUrl && !hostedAuth && !loopbackAuth) {
  throw new Error('Set VITE_SUPABASE_URL to the hosted project origin or local Supabase origin.');
}
// Pin the network policy to the selected project: HTTPS for the API and auth, WSS for multiplayer (Realtime).
const authOrigin = authUrl ? ` ${new URL(authUrl).origin} ${new URL(authUrl).origin.replace(/^http/, 'ws')}` : '';
const headers = await readFile(path, 'utf8');
await writeFile(path, headers.replace(' https://*.supabase.co wss://*.supabase.co', authOrigin)
  .replace("media-src 'self' blob:;", `media-src 'self' blob:${authUrl ? ` ${new URL(authUrl).origin}` : ''};`));
if (env.WORDSOUP_STAGING !== 'true' && /^ca-pub-\d{16}$/.test(publisher)) {
  const homepagePath = 'dist/index.html';
  const homepage = await readFile(homepagePath, 'utf8');
  const verificationTag = `<meta name="google-adsense-account" content="${publisher}" />`;
  if (!homepage.includes(verificationTag)) {
    await writeFile(homepagePath, homepage.replace(/^([ \t]*)<\/head>/im,
      (_closingHead, indent) => `${indent}  ${verificationTag}\n${indent}</head>`));
  }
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
