/**
 * "Forgot your password?" (API: POST /password/forgot, POST /password/reset).
 * The outcomes are codes, so the pages say them in the reader's language.
 */
type Fetch = typeof fetch;
const json = { 'Content-Type': 'application/json' };

export type LinkRequestOutcome = 'sent' | 'too-many' | 'failed';
/** The password itself was refused as easy to guess (the link still works). */
export type GuessableCode = 'password_from_email' | 'password_common_word' | 'password_pattern';
const GUESSABLE: readonly string[] = ['password_from_email', 'password_common_word', 'password_pattern'];
export type ResetOutcome = 'done' | 'invalid' | 'too-many' | 'failed' | GuessableCode;

/** Asks for a reset link. "sent" whether or not the address has an account: the API doesn't say. */
export async function askForResetLink(email: string, fetcher: Fetch = fetch): Promise<LinkRequestOutcome> {
  try {
    const response = await fetcher('/api/v1/password/forgot', { method: 'POST', headers: json, body: JSON.stringify({ email: email.trim() }) });
    if (response.status === 202) return 'sent';
    return response.status === 429 ? 'too-many' : 'failed';
  } catch {
    return 'failed';
  }
}

/** Sets the new password with the link's token. */
export async function chooseNewPassword(token: string, newPassword: string, fetcher: Fetch = fetch): Promise<ResetOutcome> {
  try {
    const response = await fetcher('/api/v1/password/reset', { method: 'POST', headers: json, body: JSON.stringify({ token, newPassword }) });
    if (response.ok) return 'done';
    if (response.status === 429) return 'too-many';
    if (response.status === 400) {
      // A refused token says so in `error`; a malformed request lists `issues`.
      const body = await response.json().catch(() => null);
      if (body && GUESSABLE.includes(body.code)) return body.code as GuessableCode;
      return body && typeof body.error === 'string' && !body.issues ? 'invalid' : 'failed';
    }
    return 'failed';
  } catch {
    return 'failed';
  }
}

/** An invitation link (#token=...&welcome=1): the page greets a newcomer instead of talking of a reset. */
export function welcomeFromHash(hash: string): boolean {
  return new globalThis.URLSearchParams(hash.replace(/^#/, '')).get('welcome') === '1';
}

/** The token from the link's fragment (#token=...), or null when there is none or it can't be one. */
export function tokenFromHash(hash: string): string | null {
  const token = new globalThis.URLSearchParams(hash.replace(/^#/, '')).get('token');
  return token && /^[A-Za-z0-9_-]{20,200}$/.test(token) ? token : null;
}
