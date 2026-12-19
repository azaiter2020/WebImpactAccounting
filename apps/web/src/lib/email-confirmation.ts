/**
 * Confirming an email address (API: GET /me emailVerified, POST /me/email-confirmation,
 * POST /email/confirm). Outcomes are codes, so the pages say them in the reader's language.
 */
import { readApiError } from './api-error';

type Fetch = typeof fetch;
const json = { 'Content-Type': 'application/json' };

export type ConfirmOutcome = 'confirmed' | 'invalid' | 'too-many' | 'failed';

/** Confirms the address with the link's token. */
export async function confirmEmail(token: string, fetcher: Fetch = fetch): Promise<ConfirmOutcome> {
  try {
    const response = await fetcher('/api/v1/email/confirm', { method: 'POST', headers: json, body: JSON.stringify({ token }) });
    if (response.ok) return 'confirmed';
    if (response.status === 429) return 'too-many';
    return response.status === 400 ? 'invalid' : 'failed';
  } catch {
    return 'failed';
  }
}

/** Whether the signed-in user's address is confirmed, and what it is. */
export async function emailStatus(accessToken: string, fetcher: Fetch = fetch): Promise<{ email: string; emailVerified: boolean }> {
  const response = await fetcher('/api/v1/me', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load your account');
  const me = await response.json();
  return { email: String(me.email), emailVerified: me.emailVerified === true };
}

/** Emails the signed-in user a link that confirms their address; how many hours it works. */
export async function askForConfirmation(accessToken: string, fetcher: Fetch = fetch): Promise<number> {
  const response = await fetcher('/api/v1/me/email-confirmation', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw await readApiError(response, 'Unable to send the confirmation link');
  return Number((await response.json()).hours);
}
