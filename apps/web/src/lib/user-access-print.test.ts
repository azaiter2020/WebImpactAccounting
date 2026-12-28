import { describe, expect, it } from 'vitest';
import type { Role, User } from './users';
import { userAccessDocument } from './user-access-print';

const user = (id: string, first: string, extra: Partial<User> = {}): User => ({
  id, email: `${first.toLowerCase()}@x.test`, firstName: first, lastName: 'Test', status: 'ACTIVE', roles: [], createdAt: '2026-03-04T10:00:00Z',
  passwordSet: true, emailVerified: true, ...extra,
});
const roles: Role[] = [
  { id: 'r1', name: 'tenant_admin', description: 'Tenant administration: everything', isSystem: true },
  { id: 'r2', name: 'clerk', description: null, isSystem: false },
];

describe('userAccessDocument', () => {
  it('lists people by name with status, notes and roles, and counts them', () => {
    const doc = userAccessDocument([
      user('2', 'Zeina', { roles: ['clerk', 'tenant_admin'] }),
      user('1', 'Adam', { status: 'SUSPENDED' }),
      user('3', 'Maya', { passwordSet: false, roles: ['clerk'] }),
    ], roles, ' Impact SARL ', '2026-12-25');
    expect(doc.company).toBe('Impact SARL');
    expect(doc.rows.map((r) => r.name)).toEqual(['Adam Test', 'Maya Test', 'Zeina Test']);
    expect(doc.rows[0]).toMatchObject({ status: 'Suspended', active: false, roles: '', added: '2026-03-04' });
    expect(doc.rows[1]!.notes).toEqual(['Invited, no password yet']);
    expect(doc.rows[2]).toMatchObject({ roles: 'clerk, Tenant administration', notes: [] });
    expect(doc).toMatchObject({ asOf: '2026-12-25', active: 2, inactive: 1, noRole: 1 });
  });
});
