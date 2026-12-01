import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';
import { loadEnv } from 'vite';

const args = process.argv.slice(2);
const checkOnly = args.at(-1) === '--check';
if (checkOnly) args.pop();
const [target, refArg, projectArg, ...options] = args;
const stage = target === 'staging';
const project = projectArg || (stage ? 'wordsoup-staging' : 'wordsoup');

function fail(message) { throw new Error(message); }

async function deploy() {
  if ((!stage && target !== 'production') ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(project) || options.length) {
    fail('Usage: npm run deploy:local -- <staging|production> [Supabase project ref] [Pages project] [--check]');
  }
  const setupPath = `.env.deploy-${target}.local`;
  // Read deployment secrets literally so characters such as $ are preserved in passwords.
  const setup = existsSync(setupPath) ? parseEnv(readFileSync(setupPath, 'utf8')) : {};
  const local = Object.fromEntries(Object.entries(setup).filter(([name]) =>
    /^(CLOUDFLARE|SUPABASE)_/.test(name) || ['VITE_SUPABASE_PUBLIC_KEY', 'VITE_TURNSTILE_SITE_KEY'].includes(name),
  ));
  const ref = refArg || process.env.SUPABASE_PROJECT_REF || local.SUPABASE_PROJECT_REF;
  if (!/^[a-z0-9]{20}$/.test(ref ?? '')) fail(`Enter the Supabase project ref in ${setupPath}.`);

  const client = loadEnv(target, process.cwd(), 'VITE_');
  const url = `https://${ref}.supabase.co`;
  if (client.VITE_SUPABASE_URL && client.VITE_SUPABASE_URL.replace(/\/$/, '') !== url) {
    fail('The client Supabase URL points to a different project. Check the selected target environment.');
  }
  const key = process.env.VITE_SUPABASE_PUBLIC_KEY || local.VITE_SUPABASE_PUBLIC_KEY || client.VITE_SUPABASE_PUBLIC_KEY;
  if (!key) fail(`Set VITE_SUPABASE_PUBLIC_KEY in ${setupPath}.`);
  if (!/^sb_publishable_[\w-]+$/.test(key) && !isLegacyAnonKey(key, ref)) {
    fail('VITE_SUPABASE_PUBLIC_KEY must be a Supabase publishable key or the selected project’s legacy anon key.');
  }

  const env = {
    ...client, ...local, ...process.env, VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLIC_KEY: key,
    WORDSOUP_STAGING: String(stage), WRANGLER_SEND_METRICS: 'false',
  };
  if (stage || env.WORDSOUP_MONETIZATION_APPROVED !== 'true') env.VITE_ADS_PROVIDER = '';
  if (checkOnly) {
    console.log(`Local settings validated for ${target} (${project}). No deployment commands ran.`);
    return;
  }

  if (!env.CLOUDFLARE_API_TOKEN || !/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '')) {
    fail(`Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in .env.deploy-${target}.local.`);
  }
  if (!stage && gitOutput(['branch', '--show-current']) !== 'main') {
    fail('Production deployment requires a checkout of main.');
  }
  if (!stage && gitOutput(['status', '--porcelain'])) {
    fail('Commit the intended production changes before deploying.');
  }
  if (!process.stdin.isTTY) fail('Run deployment from an interactive terminal.');

  const branch = stage ? 'staging' : 'main';
  const pages = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${project}`, {
    headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!pages.ok) fail('Wrangler target could not be verified. Check the Pages project and account-scoped token.');
  const { result } = await pages.json();
  if (result?.name !== project || result.production_branch !== (stage ? 'withheld' : branch)) {
    fail(`The Pages project must use ${stage ? 'withheld' : branch} as its production branch for this target.`);
  }
  if (stage) {
    const host = `https://staging.${project}.pages.dev/`;
    const gate = await fetch(host, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (!isAccessGate(gate)) fail('The staging URL did not challenge an unauthenticated visitor. Confirm the Access policy before uploading Word Soup.');
  }

  const phrase = stage ? 'DEPLOY PRIVATE STAGING' : 'LAUNCH WORDSOUP.IO';
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (await terminal.question(`Type ${phrase} to deploy to ${project}: `) !== phrase) fail('Deployment canceled.');
  } finally {
    terminal.close();
  }
  const removeCredentials = (prefix) => Object.fromEntries(
    Object.entries(env).filter(([name]) => !prefix.test(name)),
  );
  const buildEnv = removeCredentials(/^(CLOUDFLARE|SUPABASE)_/i);
  npm(['test'], buildEnv);
  npm(['run', 'build:verifier'], buildEnv);
  const databaseEnv = removeCredentials(/^CLOUDFLARE_/i);
  npm(['exec', '--yes', '--', 'supabase', 'link', ref], databaseEnv);
  npm(['exec', '--yes', '--', 'supabase', 'db', 'push', `--remote=${ref}`, '--yes'], databaseEnv);
  npm(['exec', '--yes', '--', 'supabase', 'functions', 'deploy', 'wordsoup',
    `--remote=${ref}`, '--use-api', '--no-verify-jwt', '--yes'], databaseEnv);
  const pagesEnv = removeCredentials(/^SUPABASE_/i);
  npm(['exec', '--no', '--', 'wrangler', 'pages', 'deploy', 'dist', '--project-name', project, '--branch', branch], pagesEnv);
}

function npm(args, env) {
  if (!process.env.npm_execpath) fail('Run this script through npm.');
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], { env, stdio: 'inherit' });
  if (result.error || result.status !== 0) fail(`Deployment stopped at npm ${args[0]}.`);
}

function gitOutput(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error || result.status !== 0) fail('Could not verify the local Git checkout.');
  return result.stdout.trim();
}

function isLegacyAnonKey(key, ref) {
  try {
    const [, payload] = key.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return claims.role === 'anon' && claims.ref === ref;
  } catch {
    return false;
  }
}

function isAccessGate(response) {
  if (![301, 302, 303, 307, 308].includes(response.status)) return false;
  try {
    const login = new URL(response.headers.get('Location'));
    return login.protocol === 'https:' && login.hostname.endsWith('.cloudflareaccess.com') &&
      login.pathname.startsWith('/cdn-cgi/access/login/');
  } catch {
    return false;
  }
}

deploy().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
