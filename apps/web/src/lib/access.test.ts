import { describe, expect, it, vi } from 'vitest';
import { SCREEN_PERMISSIONS, accessFromToken, canOpen, loadAccess, sameAccess } from './access';

const tokenWith = (payload: object) =>
  `h.${globalThis.btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;

describe('access', () => {
  it('shows a screen to holders of any of its permissions', () => {
    const clerk = { roles: ['ap_clerk'], permissions: ['ap.supplier.read', 'organization.period.read'] };
    expect(canOpen('/ap', clerk)).toBe(true);
    expect(canOpen('/periods', clerk)).toBe(true);
    expect(canOpen('/users', clerk)).toBe(false);
    expect(canOpen('/phase4', { roles: [], permissions: ['tax.report.read'] })).toBe(true);
    expect(canOpen('/phase4', { roles: [], permissions: [] })).toBe(false);
  });

  it('shows everything while access is unknown, and screens it does not list', () => {
    expect(canOpen('/users', null)).toBe(true);
    expect(canOpen('/notifications', { roles: [], permissions: [] })).toBe(true);
  });

  it('lists a permission for every menu screen', () => {
    for (const needed of Object.values(SCREEN_PERMISSIONS)) expect(needed.length).toBeGreaterThan(0);
  });

  it('reads roles and permissions from the token until /me answers', () => {
    expect(accessFromToken(tokenWith({ roles: ['cashier'], permissions: ['cash.read', '??>>'] }))).toEqual({ roles: ['cashier'], permissions: ['cash.read', '??>>'] });
    expect(accessFromToken(tokenWith({ sub: 'x' }))).toBeNull();
    expect(accessFromToken('not-a-token')).toBeNull();
    expect(accessFromToken('a.%%%.c')).toBeNull();
  });

  it('loads the roles held now from /me', async () => {
    const fetcher = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ id: 'u', roles: ['auditor'], permissions: ['audit.read'] }), { status: 200 }));
    expect(await loadAccess('tok', fetcher)).toEqual({ roles: ['auditor'], permissions: ['audit.read'] });
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/me');
    expect(fetcher.mock.calls[0]![1].headers.Authorization).toBe('Bearer tok');
    const failing = vi.fn().mockImplementation(async () => new Response('', { status: 500 }));
    await expect(loadAccess('tok', failing)).rejects.toThrow('Unable to load your access');
  });

  it('compares reads regardless of order', () => {
    expect(sameAccess({ roles: ['a', 'b'], permissions: ['x'] }, { roles: ['b', 'a'], permissions: ['x'] })).toBe(true);
    expect(sameAccess({ roles: ['a'], permissions: ['x'] }, { roles: ['a'], permissions: [] })).toBe(false);
    expect(sameAccess(null, null)).toBe(true);
    expect(sameAccess(null, { roles: [], permissions: [] })).toBe(false);
  });
});
