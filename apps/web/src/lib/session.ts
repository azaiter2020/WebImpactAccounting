/**
 * Signing in to the API (POST /api/v1/login) and keeping the session in this
 * browser tab: sessionStorage, so it ends when the tab closes. Access tokens
 * last minutes; the session refreshes them (POST /api/v1/refresh) before they
 * expire. Without a session, the screens fall back to NEXT_PUBLIC_API_TOKEN and
 * NEXT_PUBLIC_ENTITY_ID.
 */

export type SessionUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  tenantId: string;
  roles: string[];
};

export type Session = {
  accessToken: string;
  /** null for a token pasted into NEXT_PUBLIC_API_TOKEN: it cannot be refreshed. */
  refreshToken: string | null;
  user: SessionUser | null;
  entityId: string | null;
  entityName: string | null;
};

export type Entity = { id: string; name: string; legalName: string; baseCurrency: string; status: string };

/** A refused sign-in. `mfaRequired`: ask for the authenticator code and try again. */
export class SignInError extends Error {
  constructor(message: string, readonly mfaRequired = false) {
    super(message);
    this.name = 'SignInError';
  }
}

type Fetch = typeof fetch;
type KeyValueStore = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };

const STORAGE_KEY = 'impact-erp.session';
const json = { 'Content-Type': 'application/json' };

async function message(response: Response, fallback: string): Promise<{ text: string; body: any }> {
  try {
    const body = await response.json();
    const text = body?.issues?.[0]?.message ?? body?.error;
    return { text: typeof text === 'string' ? text : fallback, body };
  } catch {
    return { text: fallback, body: null };
  }
}

export async function signIn(
  input: { email: string; password: string; mfaCode?: string; tenantId?: string }, fetcher: Fetch = fetch
): Promise<Session> {
  const response = await fetcher('/api/v1/login', { method: 'POST', headers: json, body: JSON.stringify(input) });
  if (!response.ok) {
    const { text, body } = await message(response, 'Unable to sign in');
    throw new SignInError(text, body?.mfaRequired === true);
  }
  const body = await response.json();
  return { accessToken: body.accessToken, refreshToken: body.refreshToken, user: body.user, entityId: null, entityName: null };
}

/** New tokens for the session; the old refresh token stops working. */
export async function refreshSession(session: Session, fetcher: Fetch = fetch): Promise<Session> {
  if (!session.refreshToken) throw new Error('This session cannot be refreshed');
  const response = await fetcher('/api/v1/refresh', { method: 'POST', headers: json, body: JSON.stringify({ refreshToken: session.refreshToken }) });
  if (!response.ok) throw new Error((await message(response, 'Your session has ended')).text);
  const body = await response.json();
  return { ...session, accessToken: body.accessToken, refreshToken: body.refreshToken };
}

/** Ends the session on the server too (its refresh token is revoked). */
export async function signOutOnServer(session: Session, fetcher: Fetch = fetch): Promise<void> {
  if (!session.refreshToken) return;
  await fetcher('/api/v1/logout', { method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}` } });
}

/** The tenant's active legal entities, by name. */
export async function listEntities(token: string, fetcher: Fetch = fetch): Promise<Entity[]> {
  const entities: Entity[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `?status=ACTIVE&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`/api/v1/entities${query}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (!response.ok) throw new Error((await message(response, 'Unable to load legal entities')).text);
    const page: { entities: Entity[]; nextCursor: string | null } = await response.json();
    entities.push(...page.entities);
    cursor = page.nextCursor;
  } while (cursor);
  return entities.sort((a, b) => a.name.localeCompare(b.name));
}

/** When a JWT expires (ms since the epoch), or null if it does not say. */
export function tokenExpiry(token: string): number | null {
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=');
    const exp = JSON.parse(globalThis.atob(padded)).exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** How long to wait before refreshing: a minute before expiry, or halfway for a token with two minutes or less left. */
export function refreshDelay(expiresAt: number, now: number): number {
  const left = expiresAt - now;
  return Math.max(0, left > 120_000 ? left - 60_000 : left / 2);
}

export function loadSession(store: KeyValueStore): Session | null {
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    return typeof session?.accessToken === 'string' ? session : null;
  } catch {
    return null;
  }
}

export function saveSession(store: KeyValueStore, session: Session | null): void {
  if (session) store.setItem(STORAGE_KEY, JSON.stringify(session));
  else store.removeItem(STORAGE_KEY);
}

/** The session from NEXT_PUBLIC_API_TOKEN / NEXT_PUBLIC_ENTITY_ID, if set (cannot be refreshed). */
export function sessionFromEnv(token: string | undefined, entityId: string | undefined): Session | null {
  if (!token) return null;
  return { accessToken: token, refreshToken: null, user: null, entityId: entityId || null, entityName: null };
}

/** Where to go after signing in: the page that sent the user here, if it is one of ours. */
export function afterSignIn(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/sign-in') ? next : '/periods';
}

export function userName(user: Pick<SessionUser, 'firstName' | 'lastName' | 'email'>): string {
  return `${user.firstName} ${user.lastName}`.trim() || user.email;
}
