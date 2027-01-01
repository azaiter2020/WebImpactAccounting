/** The tenant's users and their roles (API: /api/v1/users, /api/v1/roles). */

import { ApiError, readApiError } from './api-error';
import { MESSAGES, translate, type Locale, type MessageKey } from './i18n';

export type UserStatus = 'ACTIVE' | 'LOCKED' | 'SUSPENDED' | 'PENDING_VERIFICATION';

export type User = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: UserStatus;
  /** Role names (tenant-wide grants that have not expired). */
  roles: string[];
  createdAt: string;
  /** False while an invitation is pending: added without a password and has not chosen one yet. */
  passwordSet?: boolean;
  /** False until they show they read mail at the address (a confirmation, invitation or reset link). */
  emailVerified?: boolean;
};

/** Someone removed from this company (GET /users/removed). */
export type RemovedUser = { id: string; email: string; firstName: string; lastName: string; removedAt: string };

/** A refused user creation; `removedUserId` when the email belongs to someone removed from this company. */
export class CreateUserError extends ApiError {
  constructor(message: string, readonly removedUserId: string | null = null, code?: string, details: Record<string, string | number> = {}) {
    super(message, code, details);
    this.name = 'CreateUserError';
  }
}

export type Role = { id: string; name: string; description: string | null; isSystem: boolean };

export type NewUser = { email: string; firstName: string; lastName: string; password?: string; roles: string[] };

export type UserChanges = { firstName?: string; lastName?: string; status?: Exclude<UserStatus, 'PENDING_VERIFICATION'>; roles?: string[] };

type Fetch = typeof fetch;

/** Roles handed out elsewhere: external auditors on their own screen, platform operators by the platform. */
export const MANAGED_ELSEWHERE: Record<string, string> = {
  external_auditor: 'Engaged on the External auditors screen, with an end date.',
  platform_operator: 'Granted by platform operators only.',
};

export const STATUS_LABELS: Record<UserStatus, string> = {
  ACTIVE: 'Active',
  LOCKED: 'Locked',
  SUSPENDED: 'Suspended',
  PENDING_VERIFICATION: 'Pending verification',
};

export const MIN_PASSWORD_LENGTH = 12;

/** A user status's name in the locale; an unknown status as it is. */
export function statusLabel(status: string, locale: Locale = 'en'): string {
  if (!Object.hasOwn(STATUS_LABELS, status)) return status;
  return locale === 'en' ? STATUS_LABELS[status as UserStatus] : translate(locale, `usr.status.${status as UserStatus}`);
}

/** Where a role managed elsewhere is handed out, in the locale. */
export const managedElsewhere = (name: string, locale: Locale = 'en') =>
  (locale === 'en' || !Object.hasOwn(MESSAGES.en, `usr.managed.${name}`) ? MANAGED_ELSEWHERE[name] ?? '' : translate(locale, `usr.managed.${name}` as MessageKey));

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);

/** Every user of the tenant, following the pages of /users. */
export async function listUsers(token: string, fetcher: Fetch = fetch): Promise<User[]> {
  const users: User[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`/api/v1/users${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load users');
    const page: { users: User[]; nextCursor: string | null } = await response.json();
    users.push(...page.users);
    cursor = page.nextCursor;
  } while (cursor);
  return users;
}

export async function listRoles(token: string, fetcher: Fetch = fetch): Promise<Role[]> {
  const response = await fetcher('/api/v1/roles', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load roles');
  return (await response.json()).roles;
}

/** Creates a member of this tenant. Without a password they are emailed a link to choose one (`invited`). */
export async function createUser(
  token: string, input: NewUser, fetcher: Fetch = fetch
): Promise<{ id: string; email: string; status: string; invited?: boolean }> {
  const body = { ...input, ...(input.password ? {} : { password: undefined }) };
  const response = await fetcher('/api/v1/users', { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) {
    if (response.status === 409) {
      const body = await response.clone().json().catch(() => null);
      if (typeof body?.removedUserId === 'string') {
        throw new CreateUserError(typeof body.error === 'string' ? body.error : 'This person was removed from this company', body.removedUserId, typeof body.code === 'string' ? body.code : undefined);
      }
    }
    const refused = await failure(response, 'Unable to create the user');
    throw new CreateUserError(refused.message, null, refused.code, refused.details);
  }
  return response.json();
}

/** People removed from this company, most recently removed first. */
export async function listRemovedUsers(token: string, fetcher: Fetch = fetch): Promise<RemovedUser[]> {
  const response = await fetcher('/api/v1/users/removed', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load removed users');
  return (await response.json()).users;
}

/** Re-adds someone removed from this company, with these role ids (their earlier roles do not come back). */
export async function restoreUser(
  token: string, id: string, roles: string[], fetcher: Fetch = fetch
): Promise<{ id: string; email: string; status: string; roles: string[] }> {
  const response = await fetcher(`/api/v1/users/${encodeURIComponent(id)}/restore`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify({ roles }),
  });
  if (!response.ok) throw await failure(response, 'Unable to re-add the user');
  return response.json();
}

/** Changes names, status and/or roles (role ids; the list replaces the user's tenant-wide roles). */
export async function updateUser(token: string, id: string, changes: UserChanges, fetcher: Fetch = fetch): Promise<User> {
  const response = await fetcher(`/api/v1/users/${encodeURIComponent(id)}`, { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(changes) });
  if (!response.ok) throw await failure(response, 'Unable to update the user');
  return response.json();
}

/** Emails a new invitation link to a member who has not chosen a password yet (the earlier link stops working). */
export async function resendInvitation(token: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/v1/users/${encodeURIComponent(id)}/invitation`, { method: 'POST', headers: headers(token, true), body: '{}' });
  if (!response.ok) throw await failure(response, 'Unable to send the invitation');
}

/** Whether to offer sending the invitation again: an active member still without a password. */
export function invitationPending(user: Pick<User, 'status' | 'passwordSet'>): boolean {
  return user.status === 'ACTIVE' && user.passwordSet === false;
}

/** Signs in with a password but has not confirmed the address yet (an invitation pending says enough). */
export function emailUnconfirmed(user: Pick<User, 'status' | 'passwordSet' | 'emailVerified'>): boolean {
  return user.status === 'ACTIVE' && user.passwordSet !== false && user.emailVerified === false;
}

/**
 * Resets the user's password to a temporary one: `password` if given, else one the
 * server generates and returns once. The user must choose their own at next sign-in.
 */
export async function resetPassword(
  token: string, id: string, password?: string, fetcher: Fetch = fetch
): Promise<{ temporaryPassword: string | null }> {
  const response = await fetcher(`/api/v1/users/${encodeURIComponent(id)}/password-reset`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(password ? { password } : {}),
  });
  if (!response.ok) throw await failure(response, 'Unable to reset the password');
  return response.json();
}

/** Why this screen will not reset this user's password, or null (the server also refuses users of other companies). */
export function resetBlocker(user: Pick<User, 'id' | 'roles'>, currentUserId: string | null, locale: Locale = 'en'): string | null {
  if (currentUserId && user.id === currentUserId) return translate(locale, 'usr.reset.self');
  if (user.roles.includes('platform_operator')) return translate(locale, 'usr.reset.operator');
  return null;
}

/**
 * Removes the user from this company (DELETE /users/:id): their roles and notifications
 * here go, and they can no longer sign in to it. Their account, history and other
 * companies stay.
 */
export async function removeUser(token: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/v1/users/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to remove the user');
}

/** Why this screen will not remove this user, or null. Mirrors the server's refusals. */
export function removeBlocker(
  user: Pick<User, 'id' | 'roles'>, currentUserId: string | null, users: Pick<User, 'id' | 'roles'>[], locale: Locale = 'en'
): string | null {
  if (currentUserId && user.id === currentUserId) return translate(locale, 'usr.remove.self');
  if (user.roles.includes('platform_operator')) return translate(locale, 'usr.remove.operator');
  if (user.roles.includes('tenant_admin') && !users.some((u) => u.id !== user.id && u.roles.includes('tenant_admin'))) {
    return translate(locale, 'usr.remove.onlyAdmin');
  }
  return null;
}

export function displayName(user: Pick<User, 'firstName' | 'lastName' | 'email'>): string {
  return `${user.firstName} ${user.lastName}`.trim() || user.email;
}

/**
 * "Tenant administration" for tenant_admin; the name itself when a role has no description.
 * In Arabic a known role's Arabic name.
 */
export function roleLabel(role: Pick<Role, 'name' | 'description'> & { isSystem?: boolean }, locale: Locale = 'en'): string {
  // A company's own role is called what the company called it.
  if (role.isSystem === false) return role.name;
  if (locale !== 'en' && Object.hasOwn(MESSAGES.en, `role.${role.name}`)) return translate(locale, `role.${role.name}` as MessageKey);
  return role.description?.split(':')[0]?.trim() || role.name.replace(/_/g, ' ');
}

/** Roles this screen hands out: the tenant's own and system roles, except those managed elsewhere; system roles first. */
export function assignableRoles(roles: Role[]): Role[] {
  return roles
    .filter((r) => !(r.name in MANAGED_ELSEWHERE))
    .sort((a, b) => Number(b.isSystem) - Number(a.isSystem) || roleLabel(a).localeCompare(roleLabel(b)));
}

/** The ids of a user's roles (the API lists names), preferring the tenant's own role over a system role of the same name. */
export function roleIds(names: string[], roles: Role[]): string[] {
  return names.flatMap((name) => {
    const matches = roles.filter((r) => r.name === name).sort((a, b) => Number(a.isSystem) - Number(b.isSystem));
    return matches[0] ? [matches[0].id] : [];
  });
}

/** Users whose name or email contains the text (any case), active ones first, then by name. */
export function filterUsers(users: User[], text: string): User[] {
  const needle = text.trim().toLowerCase();
  return users
    .filter((u) => !needle || `${displayName(u)} ${u.email}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE') || displayName(a).localeCompare(displayName(b)));
}

/** Why the new-user form cannot be sent, or null. */
export function newUserProblem(input: { email: string; firstName: string; lastName: string; password: string }, locale: Locale = 'en'): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) return translate(locale, 'usr.pv.email');
  if (!input.firstName.trim() || !input.lastName.trim()) return translate(locale, 'usr.pv.name');
  if (input.password && input.password.length < MIN_PASSWORD_LENGTH) return translate(locale, 'usr.pv.password', { n: MIN_PASSWORD_LENGTH });
  return null;
}

/**
 * A warning before saving changes to your own account that would lock you out of
 * managing users: dropping tenant_admin, or suspending or locking yourself.
 */
export function selfLockoutWarning(
  user: Pick<User, 'id'>, currentUserId: string | null, change: { status?: string; roleNames?: string[] }, locale: Locale = 'en'
): string | null {
  if (!currentUserId || user.id !== currentUserId) return null;
  if (change.status && change.status !== 'ACTIVE') return translate(locale, 'usr.lock.status');
  if (change.roleNames && !change.roleNames.includes('tenant_admin')) {
    return translate(locale, 'usr.lock.admin');
  }
  return null;
}
