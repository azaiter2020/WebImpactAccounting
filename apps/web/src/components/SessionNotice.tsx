'use client';

import { useSession } from './SessionProvider';

/** Asks the user to sign in, or to choose a legal entity when the screen needs one. */
export function SessionNotice({ needsEntity = true }: { needsEntity?: boolean }) {
  const { ready, token, entityId, session } = useSession();
  if (!ready) return null;
  const next = encodeURIComponent(globalThis.location?.pathname ?? '/');
  if (session?.user?.passwordChangeRequired) {
    return <p className="error">Your password was reset. <a href={`/sign-in?next=${next}`}>Choose a new password</a> to continue.</p>;
  }
  if (!token) return <p className="error"><a href={`/sign-in?next=${next}`}>Sign in</a> to use this screen.</p>;
  if (needsEntity && !entityId) return <p className="error"><a href={`/sign-in?next=${next}`}>Choose a legal entity</a> to use this screen.</p>;
  return null;
}
