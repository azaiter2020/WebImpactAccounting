import { describe, expect, it, vi } from 'vitest';
import { BASICS, SENSITIVE, createRole, listGrantable, neededFor, newRoleForm, offered, roleFormProblem, setModule, sortRoles, withPermissions, type RoleSummary } from './roles';
import { ACTION_PERMISSIONS, can } from './access';

/** Enough of the API's permissions: each BASICS and SENSITIVE one, and what those need. */
const known = [...new Set([...BASICS, ...SENSITIVE, 'payroll.run.read', 'payroll.run.approve', 'ar.invoice.read', 'ar.customer.read', 'ap.supplier.read', 'inventory.item.read'])].map((name) => ({
  id: name, module: name.slice(0, name.indexOf('.')), action: name.slice(name.indexOf('.') + 1), description: null,
}));
const payroll = known.filter((p) => p.module === 'payroll');
const role = (name: string, isSystem: boolean): RoleSummary => ({ id: name, name, description: null, isSystem, users: 0, permissionCount: 1 });

describe('a company\'s own roles', () => {
  it('starts a new role with what nearly every screen reads', () => {
    expect(newRoleForm(known).permissions).toEqual(BASICS);
    expect(roleFormProblem(newRoleForm(known))).toBe('rol.pv.name');
    expect(roleFormProblem({ name: 'Till', description: '', permissions: [] })).toBe('rol.pv.permissions');
    expect(roleFormProblem({ name: 'Till', description: '', permissions: ['payroll.run.read'] })).toBeNull();
  });

  it('adds what a permission needs, and takes away what needs it', () => {
    const ticked = withPermissions([], ['payroll.employee.pay_update'], true, known);
    expect(ticked).toEqual(['payroll.employee.pay_read', 'payroll.employee.pay_update', 'payroll.run.read']);
    expect(withPermissions(ticked, ['payroll.employee.pay_read'], false, known)).toEqual(['payroll.run.read']);
    expect(withPermissions(ticked, ['payroll.run.read'], false, known)).toEqual([]);
  });

  it('sets a whole part of the product in one step, without the sensitive fields when only seeing', () => {
    const see = setModule(['ar.invoice.read'], payroll, 'see', known);
    expect(see).toContain('ar.invoice.read');
    expect(see).toContain('payroll.run.read');
    expect(see.filter((p) => SENSITIVE.has(p))).toEqual([]);
    expect(setModule(see, payroll, 'all', known)).toEqual(expect.arrayContaining(payroll.map((p) => `${p.module}.${p.action}`)));
    expect(setModule(see, payroll, 'none', known)).toEqual(['ar.invoice.read']);
  });

  it('puts the seeing permission behind every sensitive change, and an action on the screens behind each', () => {
    for (const permission of SENSITIVE) {
      if (permission.endsWith('_update')) expect(neededFor(permission)).toContain(permission.replace('_update', '_read'));
      expect(Object.values(ACTION_PERMISSIONS), permission).toContain(permission);
    }
  });

  it('offers only the modules the company has', () => {
    expect(offered(known, ['payroll']).some((p) => p.module === 'payroll')).toBe(false);
    expect(offered(known, [])).toHaveLength(known.length);
  });

  it('lists the company\'s own roles first', () => {
    expect(sortRoles([role('b', true), role('z', false), role('a', false)], (r) => r.name).map((r) => r.name)).toEqual(['a', 'z', 'b']);
  });

  it('asks for what may be handed out, and sends a role once each permission, tidied', async () => {
    const fetcher = vi.fn(async (url: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => new Response(JSON.stringify(
      String(url).endsWith('/permissions') ? { permissions: [{ id: '1', module: 'ar', action: 'invoice.read', description: null, grantable: true }, { id: '2', module: 'identity', action: 'user.create', description: null, grantable: false }] } : { id: 'r' }), { status: 200 }));
    expect((await listGrantable('tok', fetcher as typeof fetch)).map((p) => p.id)).toEqual(['1']);
    await createRole('tok', { name: ' Till ', description: ' ', permissions: ['b', 'a', 'b'] }, fetcher as typeof fetch);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({ name: 'Till', description: null, permissions: ['a', 'b'] });
  });
});

describe('sensitive fields', () => {
  it('are seen only with their own permission', () => {
    const access = { roles: ['till'], permissions: ['payroll.run.read'], modulesOff: [] };
    expect(can(access, 'readPayroll')).toBe(true);
    expect(can(access, 'seePay')).toBe(false);
    expect(can({ ...access, permissions: ['payroll.run.read', 'payroll.employee.pay_read'] }, 'seePay')).toBe(true);
  });
});
