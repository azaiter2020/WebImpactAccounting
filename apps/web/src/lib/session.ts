/**
 * Signing in to the API (POST /api/v1/login) and keeping the session in this
 * browser tab: sessionStorage, so it ends when the tab closes. Access tokens
 * last minutes; the session refreshes them (POST /api/v1/refresh) before they
 * expire. The refresh token never reaches this code: the API keeps it in an
 * HttpOnly cookie (X-Token-Transport: cookie), out of reach of page scripts. Without a session, the screens fall back to NEXT_PUBLIC_API_TOKEN and
 * NEXT_PUBLIC_ENTITY_ID.
 */

import { ApiError, apiErrorOf } from './api-error';
import { translate, type Locale } from './i18n';
import type { KeyRequestOptionsJSON } from './webauthn';
import { problemIn, type Problem } from './form-problem';

export type SessionUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  tenantId: string;
  roles: string[];
  /** An administrator reset the password: the API answers nothing else until the user chooses a new one. */
  passwordChangeRequired?: boolean;
};

export type Session = {
  accessToken: string;
  /** Whether the browser holds a refresh cookie for it; false for a token pasted into NEXT_PUBLIC_API_TOKEN. */
  refreshable: boolean;
  user: SessionUser | null;
  entityId: string | null;
  entityName: string | null;
  /** The company's name, kept when the user belongs to more than one (shown in the menu). */
  companyName?: string | null;
};

/** A company (tenant) the user belongs to; `current` is the one the session is in. */
export type Company = { id: string; name: string; current: boolean };

export type Entity ={ id: string; name: string; legalName: string; baseCurrency: string; status: string };

/**
 * A refused sign-in. `mfaRequired`: the password was right, ask for a second
 * factor and try again: `methods` says which the user has ('totp', 'webauthn'),
 * `webauthnOptions` is the challenge for their security keys.
 */
export class SignInError extends ApiError {
  constructor(
    message: string,
    readonly mfaRequired = false,
    readonly methods: string[] = [],
    readonly webauthnOptions: KeyRequestOptionsJSON | null = null,
    code?: string,
  ) {
    super(message, code);
    this.name = 'SignInError';
  }
}

type Fetch = typeof fetch;
type KeyValueStore = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };

const STORAGE_KEY = 'impact-erp.session';
const json = { 'Content-Type': 'application/json' };
/** Asks the API to keep the refresh token in its HttpOnly cookie rather than send it to this code. */
const cookieTransport = { 'X-Token-Transport': 'cookie' };

/** What a refusal may carry; none of it is certain, so each part is checked where it is used. */
type Refusal = {
  error?: unknown; code?: unknown; issues?: Array<{ message?: unknown } | undefined>;
  mfaRequired?: unknown; methods?: unknown; webauthnOptions?: ConstructorParameters<typeof SignInError>[3];
};

async function message(response: Response, fallback: string): Promise<{ text: string; body: Refusal | null }> {
  try {
    const body = await response.json() as Refusal | null;
    const text = body?.issues?.[0]?.message ?? body?.error;
    return { text: typeof text === 'string' ? text : fallback, body };
  } catch {
    return { text: fallback, body: null };
  }
}

/** The ApiError in a failed response (its code shown in the user's language). */
async function refusedBy(response: Response, fallback: string): Promise<ApiError> {
  const { text, body } = await message(response, fallback);
  const error = apiErrorOf(body, text);
  error.status = response.status;
  return error;
}

export async function signIn(
  input: {
    email: string; password: string; mfaCode?: string; mfaRecoveryCode?: string; webauthnResponse?: unknown; tenantId?: string;
  },
  fetcher: Fetch = fetch
): Promise<Session> {
  const response = await fetcher('/api/v1/login', { method: 'POST', headers: { ...json, ...cookieTransport }, credentials: 'same-origin', body: JSON.stringify(input) });
  if (!response.ok) {
    const { text, body } = await message(response, 'Unable to sign in');
    throw new SignInError(
      text, body?.mfaRequired === true,
      Array.isArray(body?.methods) ? body.methods.filter((m: unknown) => typeof m === 'string') : [],
      body?.webauthnOptions && typeof body.webauthnOptions.challenge === 'string' ? body.webauthnOptions : null,
      typeof body?.code === 'string' ? body.code : undefined,
    );
  }
  const body = await response.json();
  return { accessToken: body.accessToken, refreshable: true, user: body.user, entityId: null, entityName: null };
}

/** How long to wait before refreshing again after another tab's refresh won the race. */
export const RACE_RETRY_MS = 1_000;

/** The browser's refresh cookie now belongs to another user or company: another tab signed in differently. */
export class OtherSessionError extends Error {
  constructor() {
    super('This browser is now signed in as another user or company');
    this.name = 'OtherSessionError';
  }
}

/** What a failed refresh means: signed in differently, ended by the API, or a passing problem to try again after. */
export function refreshFailure(error: unknown): 'other' | 'ended' | 'retry' {
  if (error instanceof OtherSessionError) return 'other';
  return error instanceof ApiError && error.status === 401 ? 'ended' : 'retry';
}

/** How long to wait before trying a failed refresh again: 5 seconds, then twice as long each time, up to a minute. */
export const refreshRetryDelay = (failures: number): number => Math.min(60_000, 5_000 * 2 ** Math.max(0, failures - 1));

/** A new access token for the session, from the refresh cookie (which the API then replaces). */
export async function refreshSession(
  session: Session, fetcher: Fetch = fetch, pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => globalThis.setTimeout(done, ms))
): Promise<Session> {
  if (!session.refreshable) throw new Error('This session cannot be refreshed');
  const ask = () => fetcher('/api/v1/refresh', { method: 'POST', headers: { ...json, ...cookieTransport }, credentials: 'same-origin', body: '{}' });
  let response = await ask();
  // Another tab refreshed with the same cookie a moment before: the browser now holds the new one.
  if (response.status === 409) {
    await pause(RACE_RETRY_MS);
    response = await ask();
  }
  if (!response.ok) throw await refusedBy(response, 'Your session has ended');
  const body = await response.json();
  // The tabs of a browser share the cookie, so the new token may be someone else's: never carry on as them.
  if (!sameHolder(session.accessToken, body.accessToken)) throw new OtherSessionError();
  return { ...session, accessToken: body.accessToken };
}

/** Ends the session on the server too: the refresh token is revoked and its cookie removed. */
export async function signOutOnServer(session: Session, fetcher: Fetch = fetch): Promise<void> {
  if (!session.refreshable) return;
  await fetcher('/api/v1/logout', { method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}` }, credentials: 'same-origin' });
}

export const MIN_PASSWORD_LENGTH = 12;

/** Why the new password cannot be used, or null. `current` is null when the form does not ask for it. */
export function newPasswordProblem(current: string | null, next: string, confirm: string, locale: Locale = 'en'): Problem | null {
  if (current !== null && !current) return problemIn('current', translate(locale, 'pw.pv.current'));
  if (next.length < MIN_PASSWORD_LENGTH) return problemIn('new', translate(locale, 'pw.pv.short', { n: MIN_PASSWORD_LENGTH }));
  if (next !== confirm) return problemIn('confirm', translate(locale, 'pw.pv.mismatch'));
  if (current !== null && next === current) return problemIn('new', translate(locale, 'pw.pv.same'));
  return null;
}

/** Changes the signed-in user's password. The server then ends every session: sign in again with the new one. */
export async function changePassword(token: string, currentPassword: string, newPassword: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher('/api/v1/me/password', {
    method: 'POST', headers: { ...json, Authorization: `Bearer ${token}` }, body: JSON.stringify({ currentPassword, newPassword }),
  });
  if (!response.ok) throw await refusedBy(response, 'Unable to change the password');
}

/**
 * Changes the password, then signs in again with it (the change ends every session),
 * keeping the chosen entity. `session` is null when signing in again needs the user
 * (an authenticator code, say); the password is changed either way. Throws when the
 * change itself is refused.
 */
export async function changePasswordAndSignIn(
  session: Session, currentPassword: string, newPassword: string, fetcher: Fetch = fetch
): Promise<{ session: Session | null }> {
  await changePassword(session.accessToken, currentPassword, newPassword, fetcher);
  if (!session.user) return { session: null };
  try {
    const fresh = await signIn({ email: session.user.email, password: newPassword, tenantId: session.user.tenantId }, fetcher);
    return { session: { ...fresh, entityId: session.entityId, entityName: session.entityName, ...(session.companyName ? { companyName: session.companyName } : {}) } };
  } catch {
    return { session: null };
  }
}

/** The companies the signed-in user belongs to, by name. */
export async function listCompanies(token: string, fetcher: Fetch = fetch): Promise<Company[]> {
  const response = await fetcher('/api/v1/me/tenants', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (!response.ok) throw await refusedBy(response, 'Unable to load your companies');
  return (await response.json()).tenants;
}

/**
 * Moves the session to another of the user's companies: new tokens for it (the
 * old ones stop being refreshed). The legal entity is chosen again, since
 * entities belong to one company.
 */
export async function switchCompany(session: Session, company: Pick<Company, 'id' | 'name'>, fetcher: Fetch = fetch): Promise<Session> {
  const response = await fetcher('/api/v1/me/tenant', {
    method: 'POST', headers: { ...json, ...cookieTransport, Authorization: `Bearer ${session.accessToken}` }, credentials: 'same-origin',
    body: JSON.stringify({ tenantId: company.id }),
  });
  if (!response.ok) throw await refusedBy(response, 'Unable to switch company');
  const body = await response.json();
  return { accessToken: body.accessToken, refreshable: true, user: body.user, entityId: null, entityName: null, companyName: company.name };
}

/** The session with the company name to show: kept only when there is more than one company to tell apart. */
export function withCompanyName(session: Session, companies: Company[]): Session {
  const name = companies.length > 1 ? companies.find((c) => c.current)?.name ?? null : null;
  return (session.companyName ?? null) === name ? session : { ...session, companyName: name };
}

/** The tenant's active legal entities, by name. */
export async function listEntities(token: string, fetcher: Fetch = fetch): Promise<Entity[]> {
  const entities: Entity[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `?status=ACTIVE&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`/api/v1/entities${query}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (!response.ok) throw await refusedBy(response, 'Unable to load legal entities');
    const page: { entities: Entity[]; nextCursor: string | null } = await response.json();
    entities.push(...page.entities);
    cursor = page.nextCursor;
  } while (cursor);
  return entities.sort((a, b) => a.name.localeCompare(b.name));
}

/** What a JWT says, or null if it can't be read. */
function tokenClaims(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=');
    return JSON.parse(globalThis.atob(padded));
  } catch {
    return null;
  }
}

/** Whether two access tokens are for the same user in the same company (true when either can't be read). */
function sameHolder(a: string, b: string): boolean {
  const [one, two] = [tokenClaims(a), tokenClaims(b)];
  return !one || !two || (one['sub'] === two['sub'] && one['tenant_id'] === two['tenant_id']);
}

/** When a JWT expires (ms since the epoch), or null if it does not say. */
export function tokenExpiry(token: string): number | null {
  const exp = tokenClaims(token)?.['exp'];
  return typeof exp === 'number' ? exp * 1000 : null;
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
    const stored = JSON.parse(raw);
    if (typeof stored?.accessToken !== 'string') return null;
    // A session saved before the refresh cookie kept its refresh token here: drop it. With no
    // cookie behind it, it can't be refreshed and ends when its access token does.
    if ('refreshToken' in stored) {
      const { refreshToken: _dropped, ...rest } = stored;
      const session = { ...rest, refreshable: false };
      store.setItem(STORAGE_KEY, JSON.stringify(session));
      return session;
    }
    return { ...stored, refreshable: stored.refreshable === true };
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
  return { accessToken: token, refreshable: false, user: null, entityId: entityId || null, entityName: null };
}

/** Where to go after signing in: the page that sent the user here, if it is one of ours. */
export function afterSignIn(next: string | null): string {
  if (!next?.startsWith('/')) return '/overview';
  // Resolved as the browser will: it reads "/\host" as "//host" and drops tabs and line breaks.
  const here = 'http://this-app.invalid';
  const url = URL.canParse(next, here) ? new URL(next, here) : null;
  if (!url || url.origin !== here || url.pathname.startsWith('//') || url.pathname.startsWith('/sign-in')) return '/overview';
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Where a platform operator goes after signing in: they hold only platform permissions, so
 * there are no companies to choose; the page asked for, else the Tenants screen.
 */
export function afterOperatorSignIn(next: string | null): string {
  const asked = afterSignIn(next);
  return asked === '/overview' ? '/platform/tenants' : asked;
}

export const isPlatformOperator = (user: Pick<SessionUser, 'roles'> | null | undefined): boolean =>
  Boolean(user?.roles.includes('platform_operator'));

export function userName(user: Pick<SessionUser, 'firstName' | 'lastName' | 'email'>): string {
  return `${user.firstName} ${user.lastName}`.trim() || user.email;
}

/** Up to two letters for the user's avatar: first and last name, else the email's first letter. */
export function userInitials(user: Pick<SessionUser, 'firstName' | 'lastName' | 'email'>): string {
  const letters = [user.firstName, user.lastName].map((part) => part.trim().charAt(0)).join('');
  return (letters || user.email.trim().charAt(0) || '?').toUpperCase();
}
