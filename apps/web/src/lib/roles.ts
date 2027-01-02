/**
 * Settings › Roles and permissions: the system's roles, and the company's own, made of any permissions it
 * may hand out (API: /api/v1/roles, /api/v1/permissions). A permission opens a part of the product, an
 * action in it, or one sensitive field (SENSITIVE). A change reaches the people who hold the role at once.
 */
import { switchedOff } from './access';
import { readApiError } from './api-error';
import { permissionName, type Permission } from './sod-rules';

type Fetch = typeof fetch;

export type RoleSummary = { id: string; name: string; description: string | null; isSystem: boolean; users: number; permissionCount: number };
export type RoleDetail = RoleSummary & { permissions: string[] };
export type GrantablePermission = Permission & { grantable: boolean };
export type RoleForm = { name: string; description: string; permissions: string[] };

async function send<T>(fetcher: Fetch, path: string, token: string, fallback: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetcher(`/api/v1${path}`, {
    method, cache: 'no-store',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.status === 204 ? (undefined as T) : response.json();
}

export const listRoleSummaries = async (token: string, fetcher: Fetch = fetch) =>
  (await send<{ roles: RoleSummary[] }>(fetcher, '/roles', token, 'Unable to load the roles')).roles;
export const getRole = (token: string, id: string, fetcher: Fetch = fetch) =>
  send<RoleDetail>(fetcher, `/roles/${encodeURIComponent(id)}`, token, 'Unable to load the role');
export const createRole = (token: string, form: RoleForm, fetcher: Fetch = fetch) =>
  send<RoleDetail>(fetcher, '/roles', token, 'Unable to add the role', 'POST', roleInput(form));
export const updateRole = (token: string, id: string, form: RoleForm, fetcher: Fetch = fetch) =>
  send<RoleDetail>(fetcher, `/roles/${encodeURIComponent(id)}`, token, 'Unable to change the role', 'PUT', roleInput(form));
export const deleteRole = (token: string, id: string, fetcher: Fetch = fetch) =>
  send<void>(fetcher, `/roles/${encodeURIComponent(id)}`, token, 'Unable to delete the role', 'DELETE');

/** The permissions a company may put in a role of its own. */
export const listGrantable = async (token: string, fetcher: Fetch = fetch) =>
  (await send<{ permissions: GrantablePermission[] }>(fetcher, '/permissions', token, 'Unable to load the permissions')).permissions.filter((p) => p.grantable);

export const roleInput = (form: RoleForm) => ({
  name: form.name.trim(), description: form.description.trim() || null, permissions: [...new Set(form.permissions)].sort(),
});

/** The permissions on single fields rather than on whole records. */
export const SENSITIVE: ReadonlySet<string> = new Set([
  'inventory.item.cost_read', 'ar.customer.credit_read', 'ar.customer.credit_update', 'ap.supplier.bank_read', 'ap.supplier.bank_update',
  'payroll.employee.pay_read', 'payroll.employee.pay_update', 'payroll.employee.personal_read', 'payroll.employee.personal_update',
]);

/** What nearly every screen reads: the companies, their periods, branches, currencies, rates and tax codes. A new role starts with them. */
export const BASICS = [
  'organization.entity.read', 'organization.branch.read', 'organization.dimension.read', 'organization.period.read',
  'masterdata.currency.read', 'masterdata.exchangerate.read', 'masterdata.taxcode.read',
];

export const newRoleForm = (known: readonly Permission[]): RoleForm => {
  const names = new Set(known.map(permissionName));
  return { name: '', description: '', permissions: BASICS.filter((p) => names.has(p)) };
};

/** The reading permission an action is of no use without: the first line that matches. */
const NEEDS: ReadonlyArray<readonly [start: string, needed: string | null]> = [
  ['ar.series', null], ['ar.customer', 'ar.customer.read'], ['ar', 'ar.invoice.read'],
  ['ap.claim', null], ['ap.supplier', 'ap.supplier.read'], ['ap', 'ap.invoice.read'],
  ['inventory.warehouse', 'inventory.warehouse.read'], ['inventory', 'inventory.item.read'],
  ['manufacturing', 'manufacturing.read'], ['payroll', 'payroll.run.read'], ['assets', 'assets.asset.read'], ['projects', 'projects.project.read'],
  ['budget', 'budget.read'], ['crm', 'crm.pipeline.read'], ['consolidation', 'consolidation.group.read'],
  ['sales.order', 'sales.order.read'], ['sales.quotation', 'sales.quotation.read'], ['sales.price', 'sales.price.read'],
  ['purchase.order', 'purchase.order.read'], ['purchase.requisition', 'purchase.requisition.read'],
  ['accounting.journal', 'accounting.journal.read'], ['accounting.recurring', 'accounting.journal.read'], ['accounting.amortization', 'accounting.journal.read'],
  ['accounting.coa', 'accounting.coa.read'], ['accounting.postingrule', 'accounting.postingrule.read'], ['accounting.fx', 'accounting.report.view'], ['accounting.report', 'accounting.report.view'],
  ['organization.period', 'organization.period.read'], ['organization.entity', 'organization.entity.read'], ['organization.branch', 'organization.branch.read'], ['organization.dimension', 'organization.dimension.read'],
  ['masterdata.currency', 'masterdata.currency.read'], ['masterdata.exchangerate', 'masterdata.exchangerate.read'], ['masterdata.taxcode', 'masterdata.taxcode.read'],
  ['audit', 'audit.read'], ['document.attachment', 'document.attachment.read'], ['notification.email', 'notification.email.read'],
];
const under = (permission: string, start: string) => permission === start || permission.startsWith(`${start}.`);

/** What a permission needs to be of use: reading the record, and seeing a field to change it. */
export function neededFor(permission: string): string[] {
  const reading = NEEDS.find(([start]) => under(permission, start))?.[1];
  const seeing = SENSITIVE.has(permission) && permission.endsWith('_update') ? permission.replace(/_update$/, '_read') : null;
  return [reading, seeing].filter((p): p is string => Boolean(p) && p !== permission);
}

/**
 * Ticks or unticks permissions: what a ticked one needs is ticked too, and what needs an unticked one is
 * unticked, so a role never holds an action on records it cannot open.
 */
export function withPermissions(chosen: readonly string[], changed: readonly string[], on: boolean, known: readonly Permission[]): string[] {
  const names = new Set(known.map(permissionName));
  const next = new Set(chosen);
  const waiting = [...changed];
  const seen = new Set<string>();
  while (waiting.length > 0) {
    const name = waiting.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    if (on) { next.add(name); waiting.push(...neededFor(name).filter((p) => names.has(p))); }
    else { next.delete(name); waiting.push(...[...next].filter((p) => neededFor(p).includes(name))); }
  }
  return [...next].sort();
}

const isReading = (name: string) => /(^|[._])(read|view)$/.test(name) && !SENSITIVE.has(name);

/** One step for a whole part of the product: nothing, seeing its records (not the sensitive fields), or everything. */
export function setModule(chosen: readonly string[], permissions: readonly Permission[], level: 'none' | 'see' | 'all', known: readonly Permission[]): string[] {
  const names = permissions.map(permissionName);
  if (level === 'all') return withPermissions(chosen, names, true, known);
  const cleared = withPermissions(chosen, names, false, known);
  return level === 'none' ? cleared : withPermissions(cleared, names.filter(isReading), true, known);
}

/** The permissions offered: those of modules the company has. One of a switched-off module stays in a role, unseen. */
export const offered = <P extends Permission>(permissions: readonly P[], modulesOff: readonly string[]): P[] =>
  permissions.filter((p) => switchedOff(permissionName(p), modulesOff) === null);

/** Why the form cannot be saved, as a message key, or null. */
export function roleFormProblem(form: RoleForm): 'rol.pv.name' | 'rol.pv.permissions' | null {
  if (!form.name.trim()) return 'rol.pv.name';
  return form.permissions.length === 0 ? 'rol.pv.permissions' : null;
}

/** The company's own roles first, then the system's, each by the name shown. */
export const sortRoles = <R extends RoleSummary>(roles: readonly R[], label: (role: R) => string): R[] =>
  [...roles].sort((a, b) => Number(a.isSystem) - Number(b.isSystem) || label(a).localeCompare(label(b)));
