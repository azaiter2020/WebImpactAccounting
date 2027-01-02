import { describe, expect, it, vi } from 'vitest';
import { ACTION_PERMISSIONS, SCREEN_PERMISSIONS, accessFromToken, can, canOpen, loadAccess, reopenDecisions, sameAccess, screenBlocked, switchedOff } from './access';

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
    expect(await loadAccess('tok', fetcher)).toEqual({ roles: ['auditor'], permissions: ['audit.read'], modulesOff: [] });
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

  it('shows an action to holders of its permission, and everything while unknown', () => {
    const admin = { roles: ['tenant_admin'], permissions: ['identity.user.create', 'identity.user.delete'] };
    expect(can(admin, 'removeUser')).toBe(true);
    expect(can(admin, 'resetPassword')).toBe(false);
    expect(can(null, 'resetPassword')).toBe(true);
    expect(ACTION_PERMISSIONS.restoreUser).toBe('identity.user.create');
  });

  it('offers reopen decisions as the server allows them', () => {
    const request = { requestedBy: { id: 'req' }, requiredCapacities: ['CFO', 'EXTERNAL_AUDITOR'], outstandingCapacities: ['EXTERNAL_AUDITOR'] };
    const cfo = { roles: ['cfo'], permissions: ['organization.period.reopen_approve_cfo'] };
    const auditor = { roles: ['external_auditor'], permissions: ['organization.period.reopen_approve_external_auditor'] };
    const clerk = { roles: ['ap_clerk'], permissions: [] };
    // Already approved as CFO: may still reject, nothing left to approve.
    expect(reopenDecisions(cfo, 'u1', request)).toEqual({ approve: [], reject: true, cancel: false });
    expect(reopenDecisions(auditor, 'u2', request)).toEqual({ approve: ['EXTERNAL_AUDITOR'], reject: true, cancel: false });
    expect(reopenDecisions(clerk, 'u3', request)).toEqual({ approve: [], reject: false, cancel: false });
    // The requester only cancels, even when they hold an approving permission.
    expect(reopenDecisions(auditor, 'req', request)).toEqual({ approve: [], reject: false, cancel: true });
    // Nobody approves in two capacities.
    const both = { roles: [], permissions: ['organization.period.reopen_approve_cfo', 'organization.period.reopen_approve_external_auditor'] };
    expect(reopenDecisions(both, 'u1', { ...request, approvals: [{ approver: { id: 'u1' } }] }).approve).toEqual([]);
    expect(reopenDecisions(both, 'u9', { ...request, approvals: [{ approver: { id: 'u1' } }] }).approve).toEqual(['EXTERNAL_AUDITOR']);
    expect(reopenDecisions(null, 'u1', request)).toEqual({ approve: ['EXTERNAL_AUDITOR'], reject: true, cancel: true });
  });
});

describe('screens not open', () => {
  const base = { roles: ['tenant_admin'], permissions: ['inventory.item.read', 'accounting.report.view'] };
  it('says a screen is switched off when its module is off, else not open', () => {
    expect(screenBlocked('/inventory', base)).toBeNull();
    expect(screenBlocked('/manufacturing', null)).toBeNull();
    expect(screenBlocked('/manufacturing', { ...base, modulesOff: ['manufacturing'] })).toEqual({ reason: 'off', module: 'manufacturing' });
    expect(screenBlocked('/manufacturing', { ...base, modulesOff: [] })).toEqual({ reason: 'denied' });
    expect(screenBlocked('/manufacturing', base)).toEqual({ reason: 'denied' });
    // The phase 4 screen opens with any of five modules: only "off" when all of them are.
    expect(screenBlocked('/phase4', { ...base, modulesOff: ['payroll'] })).toEqual({ reason: 'denied' });
    expect(screenBlocked('/phase4', { ...base, modulesOff: ['assets', 'projects', 'tax', 'payroll', 'budgets'] }))
      .toEqual({ reason: 'off', module: 'assets' });
  });

  it('keeps the list of items for a company that sells or buys without stock, and names inventory once nothing needs it', () => {
    expect(switchedOff('inventory.item.read', ['inventory', 'payables', 'crm'])).toBeNull();
    expect(switchedOff('inventory.warehouse.read', ['inventory'])).toBe('inventory');
    expect(switchedOff('inventory.item.read', ['inventory', 'payables', 'crm', 'receivables'])).toBe('inventory');
  });

  it('reads the modules switched off from /me, and notices when they change', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ roles: [], permissions: [], modulesOff: ['payroll'] }))) as unknown as typeof fetch;
    expect((await loadAccess('tok', fetcher)).modulesOff).toEqual(['payroll']);
    expect(sameAccess({ roles: [], permissions: [], modulesOff: [] }, { roles: [], permissions: [], modulesOff: ['payroll'] })).toBe(false);
  });
});
