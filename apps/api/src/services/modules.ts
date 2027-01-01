/**
 * Modules a platform operator can switch off for a tenant (T-046). Each switch covers the
 * permissions of that part of the product, named by how they start ('crm', 'accounting.journal').
 * A permission that two switches cover (customers, for receivables and for customer relations) is
 * there while either is on: the list of items is there for whoever sells or buys, with stock or without. A tenant
 * has every module unless an entitlement row switches it off (enabled = false), so a
 * tenant with no rows has everything.
 *
 * The ledger switch covers the screens of the books: journals, reports, recurring journals, currency
 * revaluation. With it off, stock, payroll and the rest still post to the ledger, for a company that
 * keeps its books elsewhere; its records are all there when it is switched on. What posting needs (the
 * chart of accounts, fiscal periods, master data, document numbering), user administration, the audit
 * trail and the platform are not switchable.
 *
 * Plans (plan.features) are recorded only: which modules a plan includes is a commercial
 * decision, so a plan does not switch anything off by itself.
 */
export const MODULE_SWITCHES = {
  ledger: ['accounting.journal', 'accounting.report', 'accounting.recurring', 'accounting.amortization', 'accounting.fx', 'accounting.postingrule', 'report'],
  receivables: ['ar', 'sales', 'inventory.item.read', 'inventory.item.create'],
  payables: ['ap', 'purchase', 'inventory.item.read', 'inventory.item.create'],
  crm: ['crm', 'ar.customer', 'sales.quotation', 'sales.price', 'inventory.item.read', 'inventory.item.create'],
  cash: ['cash', 'accounting.reconcile'],
  inventory: ['inventory'],
  manufacturing: ['manufacturing'],
  assets: ['assets'],
  payroll: ['payroll'],
  projects: ['projects'],
  budgets: ['budget'],
  tax: ['tax'],
  consolidation: ['consolidation'],
  integrations: ['integration'],
} as const satisfies Record<string, readonly string[]>;

/** Permissions no switch takes away though a module's name covers them: every module numbers its documents. */
const ALWAYS_ON = ['ar.series'];

export type ModuleKey = keyof typeof MODULE_SWITCHES;

export const MODULE_KEYS = Object.keys(MODULE_SWITCHES) as ModuleKey[];

/** A module that cannot be on while another is off: production takes and makes stock. */
export const MODULE_NEEDS: Partial<Record<ModuleKey, ModuleKey[]>> = {
  manufacturing: ['inventory'],
};

export function isModuleKey(key: string): key is ModuleKey {
  return Object.prototype.hasOwnProperty.call(MODULE_SWITCHES, key);
}

const startsWith = (permission: string, start: string) => permission === start || permission.startsWith(`${start}.`);

/** The switches that cover a permission ('ar.invoice.create' → receivables), none for the core. */
export function modulesOfPermission(permission: string): ModuleKey[] {
  if (ALWAYS_ON.some((start) => startsWith(permission, start))) return [];
  return MODULE_KEYS.filter((key) => MODULE_SWITCHES[key].some((start) => startsWith(permission, start)));
}

/** The switch to name when a permission is gone because everything that covers it is off, else null. */
export function switchedOffModule(permission: string, off: readonly string[]): ModuleKey | null {
  const covering = modulesOfPermission(permission);
  if (covering.length === 0 || !covering.every((key) => off.includes(key))) return null;
  // Of several, the one whose own part it is: items are inventory's, though selling needs them too.
  const part = permission.slice(0, permission.indexOf('.'));
  return covering.find((key) => (MODULE_SWITCHES[key] as readonly string[]).includes(part)) ?? covering[0]!;
}

/**
 * Problems with a set of switches (every module given, true = on): the modules switched on
 * whose needs are switched off, as [module, needed] pairs.
 */
export function unmetNeeds(on: Record<ModuleKey, boolean>): Array<[ModuleKey, ModuleKey]> {
  const problems: Array<[ModuleKey, ModuleKey]> = [];
  for (const key of MODULE_KEYS) {
    if (!on[key]) continue;
    for (const needed of MODULE_NEEDS[key] ?? []) if (!on[needed]) problems.push([key, needed]);
  }
  return problems;
}

/** SQL rows (switch, start of a permission's name). */
export function moduleSwitchValuesSql(): string {
  const rows = MODULE_KEYS.flatMap((key) => MODULE_SWITCHES[key].map((start) => `('${key}', '${start}')`));
  return `(VALUES ${rows.join(', ')})`;
}

/** SQL condition: the permission `name` is one no switch takes away. */
export function alwaysOnSql(name: string): string {
  return `(${ALWAYS_ON.map((start) => `${name} = '${start}' OR starts_with(${name}, '${start}.')`).join(' OR ')})`;
}
