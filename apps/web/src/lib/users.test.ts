import { describe, expect, it, vi } from 'vitest';
import {
  CreateUserError, assignableRoles, createUser, listRemovedUsers, restoreUser, displayName, filterUsers, listRoles, listUsers, newUserProblem, removeBlocker, removeUser, resetBlocker, resetPassword, roleIds, roleLabel,
  emailUnconfirmed, invitationPending, resendInvitation, selfLockoutWarning, statusLabel,
  updateUser, type Role, type User,
} from './users';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const user = (over: Partial<User>): User => ({
  id: 'u', email: 'u@x.test', firstName: 'U', lastName: 'Ser', status: 'ACTIVE', roles: [], createdAt: '2026-12-08T00:00:00Z', ...over,
});
const role = (id: string, name: string, description: string | null, isSystem = true): Role => ({ id, name, description, isSystem });
const ROLES = [
  role('r1', 'tenant_admin', 'Tenant administration'), role('r2', 'ap_clerk', 'AP clerk'),
  role('r3', 'external_auditor', 'External auditor: read-only, may approve unlocking a locked period'),
  role('r4', 'platform_operator', 'Platform operations'), role('c1', 'reviewer', null, false), role('c2', 'ap_clerk', 'Our AP clerk', false),
];

describe('API calls', () => {
  it('lists every user across pages, and the roles', async () => {
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(200, { users: [user({ id: 'a' })], nextCursor: 'a' }))
      .mockImplementationOnce(async () => reply(200, { users: [user({ id: 'b' })], nextCursor: null }))
      .mockImplementationOnce(async () => reply(200, { roles: ROLES }));
    expect((await listUsers('tok', fetcher)).map((u) => u.id)).toEqual(['a', 'b']);
    expect(await listRoles('tok', fetcher)).toHaveLength(6);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(['/api/v1/users?limit=100', '/api/v1/users?limit=100&cursor=a', '/api/v1/roles']);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer tok' } });
  });

  it('creates a user, with a password only when one is given', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(201, { id: 'n', email: 'n@x.test', status: 'ACTIVE' }));
    await createUser('tok', { email: 'n@x.test', firstName: 'N', lastName: 'Ew', roles: ['r2'], password: 'twelve chars' }, fetcher);
    await createUser('tok', { email: 'n@x.test', firstName: 'N', lastName: 'Ew', roles: [] }, fetcher);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].method, JSON.parse(c[1].body)])).toEqual([
      ['/api/v1/users', 'POST', { email: 'n@x.test', firstName: 'N', lastName: 'Ew', roles: ['r2'], password: 'twelve chars' }],
      ['/api/v1/users', 'POST', { email: 'n@x.test', firstName: 'N', lastName: 'Ew', roles: [] }],
    ]);
  });

  it('updates a user, and reports the API\'s refusal', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, user({ status: 'SUSPENDED' })));
    await updateUser('tok', 'u1', { status: 'SUSPENDED', roles: ['r2'] }, fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/users/u1');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'PATCH', body: '{"status":"SUSPENDED","roles":["r2"]}' });
    const conflict = vi.fn().mockImplementation(async () => reply(409, { error: 'This user is an external auditor, who must hold no other role; end that assignment first' }));
    await expect(updateUser('tok', 'u1', { roles: ['r2'] }, conflict)).rejects.toThrow('external auditor');
    const exists = vi.fn().mockImplementation(async () => reply(400, { error: 'Email already registered' }));
    await expect(createUser('tok', { email: 'n@x.test', firstName: 'N', lastName: 'Ew', roles: [] }, exists)).rejects.toThrow('Email already registered');
  });
});

describe('roles', () => {
  it('leaves out roles handed out elsewhere, system roles first', () => {
    expect(assignableRoles(ROLES).map((r) => r.id)).toEqual(['r2', 'r1', 'c2', 'c1']);
  });

  it('labels roles by their description, before any colon', () => {
    expect(roleLabel(ROLES[2]!)).toBe('External auditor');
    expect(roleLabel(ROLES[4]!)).toBe('reviewer');
    // A company's own role is called what the company called it, whatever its description says.
    expect(roleLabel({ name: 'Till', description: 'Front: takes payments', isSystem: false }, 'ar')).toBe('Till');
  });

  it('maps role names to ids, preferring the tenant\'s own role', () => {
    expect(roleIds(['tenant_admin', 'ap_clerk', 'gone'], ROLES)).toEqual(['r1', 'c2']);
  });
});

describe('helpers', () => {
  it('finds users by name or email, active first', () => {
    const users = [
      user({ id: 's', firstName: 'Sam', status: 'SUSPENDED' }), user({ id: 'z', firstName: 'Zoe' }),
      user({ id: 'a', firstName: 'Ann', email: 'ann@books.test' }),
    ];
    expect(filterUsers(users, '').map((u) => u.id)).toEqual(['a', 'z', 's']);
    expect(filterUsers(users, 'BOOKS').map((u) => u.id)).toEqual(['a']);
    expect(displayName(user({ firstName: '', lastName: '' }))).toBe('u@x.test');
  });

  it('checks the new-user form', () => {
    const ok = { email: 'n@x.test', firstName: 'N', lastName: 'Ew', password: '' };
    expect(newUserProblem(ok)).toBeNull();
    expect(newUserProblem({ ...ok, email: 'nope' })).toMatch(/email/);
    expect(newUserProblem({ ...ok, lastName: ' ' })).toMatch(/first and last name/);
    expect(newUserProblem({ ...ok, password: 'short' })).toMatch(/at least 12/);
  });

  it('warns before you lock yourself out', () => {
    const me = user({ id: 'me' });
    expect(selfLockoutWarning(me, 'me', { roleNames: ['ap_clerk'] })).toMatch(/no longer manage users/);
    expect(selfLockoutWarning(me, 'me', { roleNames: ['tenant_admin'] })).toBeNull();
    expect(selfLockoutWarning(me, 'me', { status: 'SUSPENDED' })).toMatch(/signed out/);
    expect(selfLockoutWarning(me, 'other', { status: 'SUSPENDED' })).toBeNull();
    expect(selfLockoutWarning(me, null, { roleNames: [] })).toBeNull();
  });
});

describe('password reset', () => {
  it('asks the server to generate a password, or sends the one given', async () => {
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(200, { temporaryPassword: 'generated-24-characters!', passwordChangeRequired: true }))
      .mockImplementationOnce(async () => reply(200, { temporaryPassword: null, passwordChangeRequired: true }));
    expect((await resetPassword('tok', 'u1', undefined, fetcher)).temporaryPassword).toBe('generated-24-characters!');
    expect((await resetPassword('tok', 'u1', 'Temporary-pass-77', fetcher)).temporaryPassword).toBeNull();
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].method, c[1].body])).toEqual([
      ['/api/v1/users/u1/password-reset', 'POST', '{}'],
      ['/api/v1/users/u1/password-reset', 'POST', '{"password":"Temporary-pass-77"}'],
    ]);
    const refused = vi.fn().mockImplementation(async () => reply(409, { error: 'This user also belongs to other companies; they must reset their own password' }));
    await expect(resetPassword('tok', 'u1', undefined, refused)).rejects.toThrow('other companies');
  });

  it('is not offered for your own account or a platform operator', () => {
    expect(resetBlocker(user({ id: 'me' }), 'me')).toMatch(/your own account/);
    expect(resetBlocker(user({ id: 'op', roles: ['platform_operator'] }), 'me')).toMatch(/platform operators/);
    expect(resetBlocker(user({ id: 'u' }), 'me')).toBeNull();
    expect(resetBlocker(user({ id: 'u' }), null)).toBeNull();
  });
});

describe('invitations', () => {
  it('are offered again only to an active member without a password', () => {
    expect(invitationPending(user({ passwordSet: false }))).toBe(true);
    expect(invitationPending(user({ passwordSet: true }))).toBe(false);
    expect(invitationPending(user({}))).toBe(false);
    expect(invitationPending(user({ passwordSet: false, status: 'SUSPENDED' }))).toBe(false);
    expect(emailUnconfirmed(user({ passwordSet: true, emailVerified: false }))).toBe(true);
    expect(emailUnconfirmed(user({ passwordSet: true, emailVerified: true }))).toBe(false);
    // An invitation pending already says the address is not proven; no second marker.
    expect(emailUnconfirmed(user({ passwordSet: false, emailVerified: false }))).toBe(false);
    expect(emailUnconfirmed(user({ passwordSet: true, emailVerified: false, status: 'SUSPENDED' }))).toBe(false);
  });

  it('are sent again by POST, and a refusal says why', async () => {
    const fetcher = vi.fn().mockImplementationOnce(async () => reply(200, { sent: true }))
      .mockImplementationOnce(async () => reply(409, { error: 'They have already chosen a password' }));
    await resendInvitation('tok', 'u 1', fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/users/u%201/invitation');
    expect(fetcher.mock.calls[0]![1].method).toBe('POST');
    await expect(resendInvitation('tok', 'u1', fetcher)).rejects.toThrow('already chosen');
  });
});

describe('removing a user', () => {
  it('removes a user from the company with DELETE', async () => {
    const fetcher = vi.fn().mockImplementationOnce(async () => reply(204));
    await removeUser('tok', 'u 1', fetcher);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].method, c[1].headers.Authorization])).toEqual([['/api/v1/users/u%201', 'DELETE', 'Bearer tok']]);
    const refused = vi.fn().mockImplementation(async () => reply(409, { error: "This is the company's only administrator; make someone else an administrator first" }));
    await expect(removeUser('tok', 'u1', refused)).rejects.toThrow('only administrator');
    const failed = vi.fn().mockImplementation(async () => new Response('oops', { status: 500 }));
    await expect(removeUser('tok', 'u1', failed)).rejects.toThrow('Unable to remove the user');
  });

  it('does not offer removing yourself, a platform operator or the only administrator', () => {
    const admin = user({ id: 'a', roles: ['tenant_admin'] });
    const clerk = user({ id: 'c', roles: ['ap_clerk'] });
    expect(removeBlocker(user({ id: 'me', roles: ['tenant_admin'] }), 'me', [])).toMatch(/your own account/);
    expect(removeBlocker(user({ id: 'op', roles: ['platform_operator'] }), 'me', [])).toMatch(/Platform operators/);
    expect(removeBlocker(admin, 'me', [admin, clerk])).toMatch(/only administrator/);
    expect(removeBlocker(admin, 'me', [admin, clerk, user({ id: 'b', roles: ['tenant_admin'] })])).toBeNull();
    expect(removeBlocker(clerk, 'me', [admin, clerk])).toBeNull();
    expect(removeBlocker(clerk, null, [clerk])).toBeNull();
  });
});

describe('re-adding a removed user', () => {
  it('lists removed people and re-adds one with roles', async () => {
    const removed = { id: 'u1', email: 'a@x.test', firstName: 'A', lastName: 'B', removedAt: '2026-12-08T09:00:00.000Z' };
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(200, { users: [removed] }))
      .mockImplementationOnce(async () => reply(200, { id: 'u1', email: 'a@x.test', status: 'ACTIVE', roles: ['cashier'] }));
    expect(await listRemovedUsers('tok', fetcher)).toEqual([removed]);
    expect((await restoreUser('tok', 'u1', ['r9'], fetcher)).roles).toEqual(['cashier']);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].method ?? 'GET', c[1].body])).toEqual([
      ['/api/v1/users/removed', 'GET', undefined],
      ['/api/v1/users/u1/restore', 'POST', '{"roles":["r9"]}'],
    ]);
    const refused = vi.fn().mockImplementation(async () => reply(404, { error: 'No removed user with this id in this company' }));
    await expect(restoreUser('tok', 'u1', [], refused)).rejects.toThrow('No removed user');
  });

  it('tells when the email of a new user belongs to someone removed', async () => {
    const removed = vi.fn().mockImplementation(async () => reply(409, { error: 'This person was removed from this company', removedUserId: 'u1' }));
    const error = await createUser('tok', { email: 'a@x.test', firstName: 'A', lastName: 'B', roles: [] }, removed).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CreateUserError);
    expect((error as CreateUserError).removedUserId).toBe('u1');
    const taken = vi.fn().mockImplementation(async () => reply(400, { error: 'Email already registered' }));
    const other = await createUser('tok', { email: 'a@x.test', firstName: 'A', lastName: 'B', roles: [] }, taken).catch((e: unknown) => e);
    expect((other as CreateUserError).message).toBe('Email already registered');
    expect((other as CreateUserError).removedUserId).toBeNull();
  });
});

describe('users in Arabic', () => {
  it('names statuses, roles, blockers and form problems in Arabic', () => {
    expect(statusLabel('SUSPENDED', 'ar')).toBe('موقوف');
    expect(statusLabel('ODD', 'ar')).toBe('ODD');
    expect(roleLabel({ name: 'tenant_admin', description: 'Tenant administration: everything' }, 'ar')).toBe('مدير النظام');
    expect(roleLabel({ name: 'my_custom', description: 'My role: things' }, 'ar')).toBe('My role');
    expect(resetBlocker({ id: 'u', roles: [] }, 'u', 'ar')).toBe('هذا حسابك: غيّر كلمة مرورك بنفسك بدلاً من ذلك.');
    expect(newUserProblem({ email: 'a@b.co', firstName: 'A', lastName: 'B', password: 'short' }, 'ar')).toBe('يجب ألا تقل كلمة المرور عن 12 حرفاً.');
    expect(selfLockoutWarning({ id: 'u' }, 'u', { status: 'LOCKED' }, 'ar')).toContain('هذا حسابك');
  });
});
