import type { Session } from '@supabase/supabase-js';
import { authClient } from './client';

export interface AuthReturn {
  failed: boolean;
  errorCode: string | null;
}

const errorParams = ['error', 'error_code', 'error_description'];
const googleLinkKey = 'wordsoup:google-link';
const googleLinkLifetime = 15 * 60_000;

export function readAuthReturn(): AuthReturn | null {
  const query = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const failed = errorParams.some((name) => query.has(name) || fragment.has(name));
  if (!failed && !query.has('code')) return null;
  return { failed, errorCode: query.get('error_code') ?? fragment.get('error_code') };
}

export function clearAuthError(): void {
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  for (const name of errorParams) url.searchParams.delete(name);
  if (errorParams.some((name) => fragment.has(name))) url.hash = '';
  history.replaceState(history.state, '', url);
}

// An existing identity should trigger at most one retry, from the tab and guest that tried to link it.
export function shouldRetryGoogleSignIn(callback: AuthReturn, session: Session | null): boolean {
  try {
    const saved = sessionStorage.getItem(googleLinkKey);
    sessionStorage.removeItem(googleLinkKey);
    if (!saved || callback.errorCode !== 'identity_already_exists' || !session?.user.is_anonymous) return false;
    const attempt: { player: string; expiresAt: number } | null = JSON.parse(saved);
    return !!attempt && attempt.player === session.user.id && attempt.expiresAt > Date.now();
  } catch {
    return false;
  }
}

export async function startGoogleSignIn(guestId?: string): Promise<void> {
  const { auth } = await authClient();
  const options = { redirectTo: new URL('/', location.origin).href, skipBrowserRedirect: true };
  const result = guestId
    ? await auth.linkIdentity({ provider: 'google', options })
    : await auth.signInWithOAuth({ provider: 'google', options });
  if (result.error) throw result.error;
  if (!result.data.url) throw new Error('Google sign-in is currently unavailable.');
  try {
    sessionStorage.removeItem(googleLinkKey);
    if (guestId) {
      sessionStorage.setItem(googleLinkKey, JSON.stringify({ player: guestId, expiresAt: Date.now() + googleLinkLifetime }));
    }
  } catch { /* Google sign-in still works without the automatic retry. */ }
  location.assign(result.data.url);
}
