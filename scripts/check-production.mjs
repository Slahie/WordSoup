import { basename } from 'node:path';

const canonical = 'https://wordsoup.io';

export function isSupabasePublicKey(key, ref) {
  if (typeof key !== 'string') return false;
  if (/^sb_publishable_[\w-]+$/.test(key)) return true;
  try {
    const [, payload] = key.split('.');
    const token = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return token.role === 'anon' && token.ref === ref;
  } catch {
    return false;
  }
}

export async function checkProduction(env, request = fetch) {
  const ref = env.SUPABASE_PROJECT_REF ?? '';
  const publicKey = env.VITE_SUPABASE_PUBLIC_KEY;
  const siteKey = env.VITE_TURNSTILE_SITE_KEY ?? '';
  const cleanUrl = (value) => (value ?? '').trim().replace(/\/$/, '');
  const authOrigin = `https://${ref}.supabase.co`;
  if (!/^[a-z0-9]{20}$/.test(ref) || cleanUrl(env.VITE_SUPABASE_URL) !== authOrigin ||
      !isSupabasePublicKey(publicKey, ref)) throw new Error('Set the production Supabase ref, URL, and publishable key.');
  if (!/^[\w-]{20,128}$/.test(siteKey) || /^[123]x0/.test(siteKey)) {
    throw new Error('Set VITE_TURNSTILE_SITE_KEY to the live wordsoup.io widget key.');
  }
  if (!env.SUPABASE_ACCESS_TOKEN) throw new Error('Set a production Supabase token with Auth config read access.');

  const managementUrl = `https://api.supabase.com/v1/projects/${ref}`;
  const options = {
    headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  };
  const [project, auth, settings] = await Promise.all([
    request(managementUrl, options),
    request(`${managementUrl}/config/auth`, options),
    request(`${authOrigin}/auth/v1/settings`, {
      headers: { apikey: publicKey }, redirect: 'error', signal: AbortSignal.timeout(10_000),
    }),
  ]);
  if (!project.ok || (await project.json()).name !== 'wordsoup-production') {
    throw new Error('Expected the separate wordsoup-production Supabase project.');
  }
  if (!settings.ok) throw new Error('The production project rejected the supplied publishable key.');
  if (!auth.ok) throw new Error('Could not verify production Auth. Check the token has Auth config read access.');
  const config = await auth.json();
  if (!config.external_anonymous_users_enabled || config.disable_signup ||
      config.security_captcha_enabled !== true || config.security_captcha_provider !== 'turnstile') {
    throw new Error('Enable anonymous sign-ins and Cloudflare Turnstile CAPTCHA in production Supabase Auth.');
  }
  const redirects = (config.uri_allow_list ?? '').split(',').map(cleanUrl).filter(Boolean);
  if (cleanUrl(config.site_url) !== canonical || redirects.some((url) => url !== canonical)) {
    throw new Error('Set production Auth site URL and any allowed redirects to https://wordsoup.io/.');
  }
  if (config.refresh_token_rotation_enabled === false || config.mailer_autoconfirm === true) {
    throw new Error('Enable token rotation and keep email confirmation enabled in production Auth.');
  }
}

if (basename(process.argv[1] ?? '') === 'check-production.mjs') {
  try {
    await checkProduction(process.env);
    console.log('Production Supabase identity, publishable key, CAPTCHA and sign-in settings verified.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
