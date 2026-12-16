/**
 * Tenants, for platform operators (API: /api/v1/platform, platform.tenant.*).
 * A tenant is a customer of the platform: its own users, companies and data.
 * Suspending one shuts its users out at once; reactivating lets them back in;
 * cancelling is final. An operator cannot suspend or cancel the tenant they are
 * signed in to. The plan is recorded only: nothing is limited by plan yet.
 * A new tenant has no users: the operator invites its first administrator, who is
 * emailed a link to choose a password; after that its administrators add users.
 */
import { readApiError, type ApiError } from './api-error';
import { translate, type Locale } from './i18n';

export type TenantStatus = 'ACTIVE' | 'SUSPENDED' | 'CANCELLED';
export const PLANS = ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'] as const;
export type Plan = (typeof PLANS)[number];

export type Tenant = {
  id: string;
  name: string;
  legalName: string | null;
  plan: string;
  status: TenantStatus;
  createdAt: string;
  /** Active members; none means it still needs its first administrator. */
  members: number;
  /** Its only member was invited and has not chosen a password yet. */
  awaitingFirstAdministrator: boolean;
};

export type AdministratorForm = { email: string; firstName: string; lastName: string; language: 'en' | 'ar' };

export type TenantForm = { name: string; legalName: string; plan: Plan };
export type TenantChanges = Partial<{ name: string; legalName: string | null; plan: Plan; status: TenantStatus }>;
/** A lifecycle step an operator can take from a status. */
export type LifecycleStep = 'suspend' | 'reactivate' | 'cancel';

type Fetch = typeof fetch;

const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);

/** Every tenant (the API pages by 100), by name. */
export async function listTenants(token: string, fetcher: Fetch = fetch): Promise<Tenant[]> {
  const all: Tenant[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`/api/v1/platform${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the tenants');
    const page = await response.json() as { tenants: Tenant[]; nextCursor: string | null };
    all.push(...page.tenants);
    cursor = page.nextCursor;
  } while (cursor);
  return sortTenants(all);
}

export async function createTenant(token: string, form: TenantForm, fetcher: Fetch = fetch): Promise<Tenant> {
  const response = await fetcher('/api/v1/platform', { method: 'POST', headers: headers(token, true), body: JSON.stringify(tenantInput(form)) });
  if (!response.ok) throw await failure(response, 'Unable to add the tenant');
  return { ...(await response.json()), members: 0, awaitingFirstAdministrator: false };
}

/** Invites the first administrator of a tenant with no members (or sends the invitation again to the same person). */
export async function inviteFirstAdministrator(
  token: string, tenantId: string, form: AdministratorForm, fetcher: Fetch = fetch,
): Promise<{ userId: string; email: string; resent: boolean }> {
  const response = await fetcher(`/api/v1/platform/${encodeURIComponent(tenantId)}/first-administrator`, {
    method: 'POST', headers: headers(token, true),
    body: JSON.stringify({ email: form.email.trim(), firstName: form.firstName.trim(), lastName: form.lastName.trim(), language: form.language }),
  });
  if (!response.ok) throw await failure(response, 'Unable to invite the administrator');
  return response.json();
}

/** Whether the operator can invite (or re-invite) the tenant's first administrator. */
export const needsFirstAdministrator = (t: Tenant): boolean => t.status === 'ACTIVE' && (t.members === 0 || t.awaitingFirstAdministrator);

export const newAdministratorForm = (locale: 'en' | 'ar' = 'en'): AdministratorForm => ({ email: '', firstName: '', lastName: '', language: locale });

/** What is wrong with the administrator form, as the server would say it, or null. */
export function administratorFormProblem(form: AdministratorForm, locale: Locale = 'en'): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return translate(locale, 'ten.pv.email');
  if (!form.firstName.trim() || !form.lastName.trim()) return translate(locale, 'ten.pv.person');
  if (form.firstName.trim().length > 100 || form.lastName.trim().length > 100) return translate(locale, 'ten.pv.personLong');
  return null;
}

/** Saves changes; the reply has no createdAt, so the caller's copy keeps it. */
export async function updateTenant(token: string, tenant: Tenant, changes: TenantChanges, fetcher: Fetch = fetch): Promise<Tenant> {
  const response = await fetcher(`/api/v1/platform/${encodeURIComponent(tenant.id)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify(changes),
  });
  if (!response.ok) throw await failure(response, `Unable to change ${tenant.name}`);
  const saved = await response.json() as Omit<Tenant, 'createdAt'>;
  return { ...tenant, id: saved.id, name: saved.name, legalName: saved.legalName, plan: saved.plan, status: saved.status };
}

export const sortTenants = (tenants: Tenant[]): Tenant[] =>
  [...tenants].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

export const newTenantForm = (): TenantForm => ({ name: '', legalName: '', plan: 'STARTER' });

export const editTenantForm = (t: Tenant): TenantForm => ({
  name: t.name, legalName: t.legalName ?? '', plan: (PLANS as readonly string[]).includes(t.plan) ? t.plan as Plan : 'STARTER',
});

/** What is wrong with the form, as the server would say it, or null. */
export function tenantFormProblem(form: TenantForm, locale: Locale = 'en'): string | null {
  if (!form.name.trim()) return translate(locale, 'ten.pv.name');
  if (form.name.trim().length > 255 || form.legalName.trim().length > 255) return translate(locale, 'ten.pv.long');
  return null;
}

/** The body of POST /platform. */
export function tenantInput(form: TenantForm) {
  return { name: form.name.trim(), ...(form.legalName.trim() ? { legalName: form.legalName.trim() } : {}), plan: form.plan };
}

/** The PATCH body: only what differs (empty when nothing does). */
export function tenantChanges(existing: Tenant, form: TenantForm): TenantChanges {
  const changes: TenantChanges = {};
  const legalName = form.legalName.trim() || null;
  if (form.name.trim() !== existing.name) changes.name = form.name.trim();
  if (legalName !== existing.legalName) changes.legalName = legalName;
  if (form.plan !== existing.plan) changes.plan = form.plan;
  return changes;
}

/**
 * The lifecycle steps open from a status: an active tenant can be suspended or
 * cancelled, a suspended one reactivated or cancelled, a cancelled one nothing.
 * The operator's own tenant is never suspended or cancelled.
 */
export function lifecycleSteps(status: TenantStatus, own: boolean): LifecycleStep[] {
  if (status === 'CANCELLED') return [];
  const steps: LifecycleStep[] = status === 'SUSPENDED' ? ['reactivate', 'cancel'] : ['suspend', 'cancel'];
  return own ? steps.filter((s) => s === 'reactivate') : steps;
}

export const STEP_STATUS: Record<LifecycleStep, TenantStatus> = { suspend: 'SUSPENDED', reactivate: 'ACTIVE', cancel: 'CANCELLED' };

/** The tenants narrowed by a search on name or legal name, and by status. */
export function filterTenants(tenants: Tenant[], search: string, status: TenantStatus | 'all'): Tenant[] {
  const term = search.trim().toLowerCase();
  return tenants.filter((t) => (status === 'all' || t.status === status)
    && (!term || t.name.toLowerCase().includes(term) || (t.legalName ?? '').toLowerCase().includes(term)));
}
