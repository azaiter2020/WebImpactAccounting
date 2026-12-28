/**
 * The API ends a session at once when the user is removed from the company, suspended
 * or has their password reset: it answers 401 {error, sessionEnded: true}. The app
 * watches every API response for that and sends the user to sign in again.
 */

export type EndedReason = 'access' | 'inactive' | 'password-reset' | 'other-session' | 'ended';

/** What the sign-in page says. Fixed texts: the reason comes from the URL, which anyone can write. */
export const ENDED_MESSAGES: Record<EndedReason, string> = {
  access: 'You were signed out: you no longer have access to this company.',
  inactive: 'You were signed out: your account is not active. Ask your administrator.',
  'password-reset': 'You were signed out because your password was reset. Sign in with the temporary password you were given.',
  'other-session': 'You were signed out of this tab: another tab signed in as a different user or company. Sign in again to carry on here.',
  ended: 'Your session has ended. Sign in again.',
};

/** The reason for an API error message (see middleware/tenant-context.ts in the API). */
export function endedReason(serverMessage: unknown): EndedReason {
  if (typeof serverMessage !== 'string') return 'ended';
  if (serverMessage.includes('no longer have access')) return 'access';
  if (serverMessage.includes('not active')) return 'inactive';
  if (serverMessage.includes('password was reset')) return 'password-reset';
  return 'ended';
}

/** The reason when this response ends the session, else null. Reads a copy, so the caller can still read the body. */
export async function sessionEndedBy(response: Response): Promise<EndedReason | null> {
  if (response.status !== 401) return null;
  try {
    const body = await response.clone().json();
    return body?.sessionEnded === true ? endedReason(body.error) : null;
  } catch {
    return null;
  }
}

function requestUrl(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object' && 'href' in input) return String((input as { href: unknown }).href);
  if (input && typeof input === 'object' && 'url' in input) return String((input as { url: unknown }).url);
  return '';
}

/**
 * Wraps target.fetch so that an API response ending the session calls onEnded once.
 * Returns a function that restores the original fetch.
 */
export function watchSessionEnded(target: { fetch: typeof fetch }, onEnded: (reason: EndedReason) => void): () => void {
  const original = target.fetch;
  let ended = false;
  const watched: typeof fetch = async (input, init) => {
    const response = await original.call(target, input, init);
    if (!ended && requestUrl(input).includes('/api/v1/')) {
      const reason = await sessionEndedBy(response);
      if (reason && !ended) {
        ended = true;
        onEnded(reason);
      }
    }
    return response;
  };
  target.fetch = watched;
  return () => {
    if (target.fetch === watched) target.fetch = original;
  };
}

/** The sign-in address after a session ended, coming back to `currentPath` afterwards. */
export function sessionEndedUrl(reason: EndedReason, currentPath: string): string {
  const back = currentPath.startsWith('/') && !currentPath.startsWith('//') && !currentPath.startsWith('/sign-in') ? currentPath : null;
  return `/sign-in?ended=${reason}${back ? `&next=${encodeURIComponent(back)}` : ''}`;
}

/** The message for the sign-in page from its query string, or null. Unknown reasons show nothing. */
export function endedMessage(search: string): string | null {
  const reason = new globalThis.URLSearchParams(search).get('ended');
  return reason && Object.hasOwn(ENDED_MESSAGES, reason) ? ENDED_MESSAGES[reason as EndedReason] : null;
}
