/**
 * What the signed-in user may use, for showing only those screens. The API checks
 * every request against the roles held now; the token's copy can be 15 minutes old,
 * so the app re-reads them from GET /api/v1/me (on load, on returning to the tab,
 * every minute and after each token refresh).
 */

export type Access = { roles: string[]; permissions: string[] };

type Fetch = typeof fetch;

/** How often the menu re-reads the user's roles while the tab is open. */
export const ACCESS_REFRESH_MS = 60_000;

/**
 * The permissions that open each screen (any one of them), by its address: the
 * permission of the list the screen loads first.
 */
export const SCREEN_PERMISSIONS: Record<string, readonly string[]> = {
  '/ar': ['ar.customer.read'],
  '/ap': ['ap.supplier.read'],
  '/cash': ['accounting.reconcile'],
  '/inventory': ['inventory.item.read'],
  '/phase4': ['assets.asset.read', 'projects.project.read', 'tax.report.read'],
  '/phase5': ['consolidation.group.read', 'integration.export.create', 'integration.import.create', 'integration.webhook.manage'],
  '/periods': ['organization.period.read'],
  '/fiscal-years': ['organization.period.read'],
  '/users': ['identity.user.read'],
  '/external-auditors': ['identity.role.read'],
};

/** Whether to show the screen. Unknown access (not loaded yet, or a screen not listed) shows it: the API still decides. */
export function canOpen(href: string, access: Access | null): boolean {
  const needed = SCREEN_PERMISSIONS[href];
  if (!access || !needed) return true;
  return needed.some((p) => access.permissions.includes(p));
}

/** The roles and permissions in an access token, until /me answers. Null when the token can't be read. */
export function accessFromToken(token: string): Access | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const payload = JSON.parse(globalThis.atob(base64));
    if (!Array.isArray(payload.permissions)) return null;
    return { roles: Array.isArray(payload.roles) ? payload.roles : [], permissions: payload.permissions };
  } catch {
    return null;
  }
}

/** The roles and permissions held now. */
export async function loadAccess(token: string, fetcher: Fetch = fetch): Promise<Access> {
  const response = await fetcher('/api/v1/me', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (!response.ok) throw new Error('Unable to load your access');
  const body = await response.json();
  return { roles: body.roles ?? [], permissions: body.permissions ?? [] };
}

/** Whether two reads differ (to avoid re-rendering the menu when nothing changed). */
export function sameAccess(a: Access | null, b: Access | null): boolean {
  if (!a || !b) return a === b;
  const key = (x: Access) => `${[...x.roles].sort().join()}|${[...x.permissions].sort().join()}`;
  return key(a) === key(b);
}
