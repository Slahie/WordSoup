import words from '../public/data/words-v1.txt';
import blockedNames from '../scripts/blocklist.txt';
import { makeApi } from './api';

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

const need = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
};
Deno.serve(makeApi({
  url: need('SUPABASE_URL'),
  publicKey: Deno.env.get('WORDSOUP_PUBLIC_KEY') ?? need('SUPABASE_ANON_KEY'),
  serviceKey: need('SUPABASE_SERVICE_ROLE_KEY'),
  proxySecret: need('WORDSOUP_PROXY_SECRET'),
  seedSecret: need('WORDSOUP_SEED_SECRET'),
  words,
  blockedNames,
}));
