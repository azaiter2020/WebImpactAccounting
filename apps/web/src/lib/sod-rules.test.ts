import { describe, expect, it } from 'vitest';
import { translate } from './i18n';
import {
  checkSodRoles, createSodRule, editSodForm, hasConflicts, listTenantPermissions, newSodForm, permissionGroups, permissionText, sodChanges, sodFormProblem, sodInput,
  updateSodRule, type Permission, type SodRule,
} from './sod-rules';

const rule = (over: Partial<SodRule> = {}): SodRule => ({
  id: 'r1', name: 'AP prepare and pay', description: null, permissions: ['ap.invoice.create', 'ap.payment.release'],
  severity: 'ERROR', appliesTo: 'USER', isActive: true, createdAt: '2026-12-16T00:00:00.000Z', updatedAt: '2026-12-16T00:00:00.000Z',
  conflicts: { users: [], roles: [] }, ...over,
});
const perm = (module: string, action: string, description: string | null = null): Permission => ({ id: `${module}.${action}`, module, action, description });

describe('duty separation rules', () => {
  it('checks the form before sending', () => {
    expect(sodFormProblem(newSodForm())).toBe('sod.pv.name');
    expect(sodFormProblem({ ...newSodForm(), name: ' x ', permissions: ['a.b', 'a.b'] })).toBe('sod.pv.permissions');
    expect(sodFormProblem({ ...newSodForm(), name: 'x', permissions: ['a.b', 'a.c'] })).toBeNull();
  });

  it('trims, sorts and de-duplicates what it sends', () => {
    expect(sodInput({ ...newSodForm(), name: ' Pay ', description: '  ', permissions: ['b.x', 'a.y', 'b.x'] }))
      .toMatchObject({ name: 'Pay', description: null, permissions: ['a.y', 'b.x'], severity: 'ERROR', appliesTo: 'USER', isActive: true });
  });

  it('sends only what changed', () => {
    const r = rule();
    expect(sodChanges(r, editSodForm(r))).toEqual({});
    const form = { ...editSodForm(r), severity: 'WARNING' as const, permissions: ['ap.payment.release', 'ap.invoice.create'] };
    expect(sodChanges(r, form)).toEqual({ severity: 'WARNING' });
    expect(sodChanges(r, { ...form, description: 'Why', permissions: [...form.permissions, 'ap.invoice.approve'] }))
      .toEqual({ severity: 'WARNING', description: 'Why', permissions: ['ap.invoice.approve', 'ap.invoice.create', 'ap.payment.release'] });
  });

  it('groups permissions by module and finds them by name or description', () => {
    const list = [perm('ap', 'payment.release', 'Release payments'), perm('ap', 'invoice.create'), perm('accounting', 'journal.post', 'Post journals')];
    expect(permissionGroups(list).map((g) => [g.module, g.permissions.map((p) => p.action)]))
      .toEqual([['accounting', ['journal.post']], ['ap', ['invoice.create', 'payment.release']]]);
    expect(permissionGroups(list, 'release PAY').map((g) => g.permissions.map((p) => p.action))).toEqual([['payment.release']]);
    expect(permissionGroups(list, 'nothing')).toEqual([]);
  });

  it('describes permissions in the user language and finds them by those words', () => {
    const ar = (key: string, vars?: Record<string, string | number>) => translate('ar', key as never, vars);
    expect(permissionText('ap.payment.release', ar)).toBe('صرف الدفعات');
    expect(permissionText('ap.unheard.of', ar, 'Do something')).toBe('Do something');
    const list = [perm('ap', 'payment.release', 'Release payments'), perm('ap', 'invoice.create', 'Create supplier invoices')];
    const found = permissionGroups(list, 'صرف', (p) => permissionText(`${p.module}.${p.action}`, ar, p.description));
    expect(found.map((g) => g.permissions.map((p) => p.action))).toEqual([['payment.release']]);
  });

  it('leaves platform permissions out of the choice', async () => {
    const fetcher = (async () => new Response(JSON.stringify({
      permissions: [perm('platform', 'tenant.read'), perm('ap', 'invoice.create')],
    }), { status: 200 })) as unknown as typeof fetch;
    expect((await listTenantPermissions('tok', fetcher)).map((p) => p.module)).toEqual(['ap']);
  });

  it('says whether anyone holds the combination', () => {
    expect(hasConflicts(rule())).toBe(false);
    expect(hasConflicts(rule({ conflicts: { users: [], roles: [{ id: 'x', name: 'tenant_admin', isSystem: true }] } }))).toBe(true);
  });

  it('posts new rules, patches changes and keeps refusal codes', async () => {
    const calls: Array<[string, { method?: string; body?: unknown } | undefined]> = [];
    const ok = (async (url: string, init?: { method?: string; body?: unknown }) => {
      calls.push([url, init]);
      return new Response(JSON.stringify(rule()), { status: 201 });
    }) as unknown as typeof fetch;
    await createSodRule('tok', sodInput({ ...newSodForm(), name: 'A', permissions: ['a.b', 'a.c'] }), ok);
    await updateSodRule('tok', 'r 1', { isActive: false }, ok);
    expect(calls.map(([u, i]) => [u, i?.method])).toEqual([['/api/v1/sod-rules', 'POST'], ['/api/v1/sod-rules/r%201', 'PATCH']]);
    expect(JSON.parse(String(calls[1]![1]!.body))).toEqual({ isActive: false });

    const refused = (async () => new Response(JSON.stringify({ error: 'A rule with this name already exists', code: 'sod_rule_name_taken' }), { status: 409 })) as unknown as typeof fetch;
    await expect(createSodRule('tok', sodInput({ ...newSodForm(), name: 'A', permissions: ['a.b', 'a.c'] }), refused))
      .rejects.toMatchObject({ code: 'sod_rule_name_taken' });
  });

  it('asks which rules a set of roles would break', async () => {
    const calls: Array<[string, { method?: string; body?: unknown } | undefined]> = [];
    const fetcher = (async (url: string, init?: { method?: string; body?: unknown }) => {
      calls.push([url, init]);
      return new Response(JSON.stringify({ conflicts: [{ id: 'r1', name: 'Pay', severity: 'ERROR', permissions: ['a.b', 'a.c'] }] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect((await checkSodRoles('tok', ['x', 'y'], fetcher)).map((c) => c.name)).toEqual(['Pay']);
    expect(calls[0]![0]).toBe('/api/v1/sod-rules/check');
    expect(JSON.parse(String(calls[0]![1]!.body))).toEqual({ roleIds: ['x', 'y'] });
  });
});
