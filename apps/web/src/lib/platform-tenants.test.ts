import { describe, expect, it } from 'vitest';
import {
  administratorFormProblem, createTenant, editTenantForm, inviteFirstAdministrator, needsFirstAdministrator, newAdministratorForm, filterTenants, lifecycleSteps, listTenants, newTenantForm, tenantChanges, tenantFormProblem,
  tenantInput, updateTenant, type Tenant, getTenantModules, moduleChanges, setTenantModules, toggleModule, unmetModuleNeed, type TenantModule, PACKAGES, PACKAGE_KEYS, packageState, togglePackage,
} from './platform-tenants';

const tenant = (over: Partial<Tenant> = {}): Tenant => ({
  id: '11111111-1111-4111-8111-111111111111', name: 'Harbour Traders', legalName: 'Harbour Traders SAL', plan: 'STARTER',
  status: 'ACTIVE', createdAt: '2026-12-01T00:00:00.000Z', members: 1, awaitingFirstAdministrator: false, ...over,
});

describe('platform tenants', () => {
  it('loads every page and sorts by name', async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      const body = url.includes('cursor=')
        ? { tenants: [tenant({ id: 'b', name: 'Alpha' })], nextCursor: null }
        : { tenants: [tenant({ id: 'a', name: 'Zeta' })], nextCursor: 'a' };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    expect((await listTenants('tok', fetcher)).map((t) => t.name)).toEqual(['Alpha', 'Zeta']);
    expect(calls).toEqual(['/api/v1/platform?limit=100', '/api/v1/platform?limit=100&cursor=a']);
  });

  it('keeps the refusal code of a failed change', async () => {
    const fetcher = (async () => new Response(JSON.stringify({ error: 'You cannot suspend or cancel the tenant you are signed in to', code: 'tenant_own' }), { status: 409 })) as unknown as typeof fetch;
    await expect(updateTenant('tok', tenant(), { status: 'SUSPENDED' }, fetcher)).rejects.toMatchObject({ code: 'tenant_own' });
  });

  it('keeps createdAt after a change (the reply has none)', async () => {
    const fetcher = (async () => new Response(JSON.stringify({ ...tenant({ status: 'SUSPENDED' }), createdAt: undefined, settings: {}, updatedAt: 'x' }), { status: 200 })) as unknown as typeof fetch;
    const saved = await updateTenant('tok', tenant(), { status: 'SUSPENDED' }, fetcher);
    expect(saved).toEqual(tenant({ status: 'SUSPENDED' }));
  });

  it('sends a trimmed new tenant, without an empty legal name', async () => {
    let sent: unknown;
    const fetcher = (async (_url: string, init: { body?: unknown }) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify(tenant()), { status: 201 });
    }) as unknown as typeof fetch;
    await createTenant('tok', { name: '  Cedar ', legalName: ' ', plan: 'PROFESSIONAL' }, fetcher);
    expect(sent).toEqual({ name: 'Cedar', plan: 'PROFESSIONAL' });
    expect(tenantInput({ name: 'A', legalName: 'A SAL', plan: 'STARTER' })).toEqual({ name: 'A', legalName: 'A SAL', plan: 'STARTER' });
  });

  it('offers the first-administrator invitation only to an active tenant with nobody, or only its invited administrator', () => {
    expect(needsFirstAdministrator(tenant({ members: 0 }))).toBe(true);
    expect(needsFirstAdministrator(tenant({ members: 1, awaitingFirstAdministrator: true }))).toBe(true);
    expect(needsFirstAdministrator(tenant({ members: 1 }))).toBe(false);
    expect(needsFirstAdministrator(tenant({ members: 0, status: 'SUSPENDED' }))).toBe(false);
  });

  it('checks the administrator form and sends it trimmed', async () => {
    expect(administratorFormProblem(newAdministratorForm())?.text).toBe('Give a valid email address');
    expect(administratorFormProblem({ ...newAdministratorForm(), email: 'maya@cedar.test' })?.text).toBe('Give the first and last name');
    expect(administratorFormProblem({ email: 'maya@cedar.test', firstName: 'Maya', lastName: 'Khoury', language: 'ar' })).toBeNull();
    let sent: { url?: string; body?: unknown } = {};
    const fetcher = (async (url: string, init: { body?: unknown }) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify({ userId: 'u', email: 'maya@cedar.test', resent: false }), { status: 201 });
    }) as unknown as typeof fetch;
    await inviteFirstAdministrator('tok', 't1', { email: ' maya@cedar.test ', firstName: ' Maya', lastName: 'Khoury ', language: 'ar' }, fetcher);
    expect(sent).toEqual({ url: '/api/v1/platform/t1/first-administrator', body: { email: 'maya@cedar.test', firstName: 'Maya', lastName: 'Khoury', language: 'ar' } });
  });

  it('checks the form as the server does', () => {
    expect(tenantFormProblem(newTenantForm())?.text).toBe('Give the tenant a name');
    expect(tenantFormProblem({ ...newTenantForm(), name: 'x'.repeat(256) })?.text).toMatch(/255/);
    expect(tenantFormProblem({ ...newTenantForm(), name: 'Cedar' })).toBeNull();
    expect(tenantFormProblem(newTenantForm(), 'ar')?.text).not.toBe('Give the tenant a name');
  });

  it('sends only what changed', () => {
    const t = tenant();
    expect(tenantChanges(t, editTenantForm(t))).toEqual({});
    expect(tenantChanges(t, { ...editTenantForm(t), legalName: '', plan: 'ENTERPRISE' })).toEqual({ legalName: null, plan: 'ENTERPRISE' });
  });

  it('offers the lifecycle steps the server allows', () => {
    expect(lifecycleSteps('ACTIVE', false)).toEqual(['suspend', 'cancel']);
    expect(lifecycleSteps('SUSPENDED', false)).toEqual(['reactivate', 'cancel']);
    expect(lifecycleSteps('CANCELLED', false)).toEqual([]);
    expect(lifecycleSteps('ACTIVE', true)).toEqual([]);
    expect(lifecycleSteps('SUSPENDED', true)).toEqual(['reactivate']);
  });

  it('filters by name, legal name and status', () => {
    const all = [tenant(), tenant({ id: 'c', name: 'Cedar', legalName: null, status: 'SUSPENDED' })];
    expect(filterTenants(all, 'sal', 'all').map((t) => t.name)).toEqual(['Harbour Traders']);
    expect(filterTenants(all, '', 'SUSPENDED').map((t) => t.name)).toEqual(['Cedar']);
  });
});

describe('packages', () => {
  const keys = [...Object.values(PACKAGES).flat(), 'manufacturing', 'projects'];
  const current: TenantModule[] = keys.map((key) => ({ key, on: true, covers: [], needs: key === 'manufacturing' ? ['inventory'] : [] }));
  const none = Object.fromEntries(keys.map((key) => [key, false]));
  const on = (wanted: Record<string, boolean>) => Object.keys(wanted).filter((key) => wanted[key]).sort();

  it('are taken alone or together', () => {
    const payroll = togglePackage(current, none, 'payroll', true);
    expect(on(payroll)).toEqual(['payroll']);
    const both = togglePackage(current, payroll, 'stock', true);
    expect(on(both)).toEqual(['inventory', 'payroll']);
    expect(on(togglePackage(current, both, 'accounting', true))).toEqual(['assets', 'budgets', 'cash', 'inventory', 'ledger', 'payables', 'payroll', 'receivables', 'tax']);
    expect(PACKAGE_KEYS.every((p) => packageState(PACKAGE_KEYS.reduce((w, k) => togglePackage(current, w, k, true), none), p) === 'on')).toBe(true);
  });

  it('take what needs them along when they are left, and show when only part is taken', () => {
    expect(togglePackage(current, { ...none, inventory: true, manufacturing: true }, 'stock', false)).toMatchObject({ inventory: false, manufacturing: false });
    expect(packageState({ ...none, ledger: true }, 'accounting')).toBe('some');
    expect(packageState(none, 'accounting')).toBe('off');
  });

  it('never share a module, so leaving one package takes nothing from another', () => {
    const all = Object.values(PACKAGES).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('tenant modules', () => {
  const current: TenantModule[] = [
    { key: 'inventory', on: true, covers: ['inventory'], needs: [] },
    { key: 'manufacturing', on: true, covers: ['manufacturing'], needs: ['inventory'] },
    { key: 'payroll', on: false, covers: ['payroll'], needs: [] },
  ];
  const now = { inventory: true, manufacturing: true, payroll: false };

  it('sends only the switches that change', () => {
    expect(moduleChanges(current, now)).toEqual({});
    expect(moduleChanges(current, { ...now, payroll: true })).toEqual({ payroll: true });
    expect(moduleChanges(current, { ...now, manufacturing: false })).toEqual({ manufacturing: false });
  });

  it('switches off what needs a module switched off, and on what a module needs', () => {
    expect(toggleModule(current, now, 'inventory', false)).toEqual({ inventory: false, manufacturing: false, payroll: false });
    expect(toggleModule(current, { inventory: false, manufacturing: false, payroll: false }, 'manufacturing', true))
      .toEqual({ inventory: true, manufacturing: true, payroll: false });
    expect(toggleModule(current, now, 'payroll', true)).toEqual({ ...now, payroll: true });
  });

  it('finds a module wanted on without what it needs', () => {
    expect(unmetModuleNeed(current, now)).toBeNull();
    expect(unmetModuleNeed(current, { ...now, inventory: false })).toEqual(['manufacturing', 'inventory']);
  });

  it('reads and saves through the platform API', async () => {
    const calls: Array<{ url: string; init: Parameters<typeof fetch>[1] }> = [];
    const fetcher = (async (url: string, init?: Parameters<typeof fetch>[1]) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ modules: current }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await getTenantModules('tok', 't-1', fetcher)).toEqual(current);
    await setTenantModules('tok', 't-1', { payroll: true }, fetcher);
    expect(calls[1]!.url).toBe('/api/v1/platform/t-1/modules');
    expect(calls[1]!.init).toMatchObject({ method: 'PUT', body: JSON.stringify({ modules: { payroll: true } }) });
    const refused = (async () => new Response(JSON.stringify({ error: 'x', code: 'module_needs_module', details: { module: 'manufacturing', requiredModule: 'inventory' } }), { status: 409 })) as unknown as typeof fetch;
    await expect(setTenantModules('tok', 't-1', { inventory: false }, refused)).rejects.toMatchObject({ code: 'module_needs_module' });
  });
});
