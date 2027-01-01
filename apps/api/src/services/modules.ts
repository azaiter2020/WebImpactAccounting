/**
 * Modules a platform operator can switch off for a tenant (T-046). Each switch covers the
 * permission modules ('module' in 'module.action') of that part of the product. A tenant
 * has every module unless an entitlement row switches it off (enabled = false), so a
 * tenant with no rows has everything.
 *
 * The books themselves (accounting, organization, master data, reports, documents), user
 * administration, the audit trail and the platform are not switchable: switching them off
 * would leave a company without its ledger or its oversight.
 *
 * Plans (plan.features) are recorded only: which modules a plan includes is a commercial
 * decision, so a plan does not switch anything off by itself.
 */
export const MODULE_SWITCHES = {
  receivables: ['ar', 'sales', 'crm'],
  payables: ['ap', 'purchase'],
  cash: ['cash'],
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

export type ModuleKey = keyof typeof MODULE_SWITCHES;

export const MODULE_KEYS = Object.keys(MODULE_SWITCHES) as ModuleKey[];

/** A module that cannot be on while another is off: production takes and makes stock. */
export const MODULE_NEEDS: Partial<Record<ModuleKey, ModuleKey[]>> = {
  manufacturing: ['inventory'],
};

export function isModuleKey(key: string): key is ModuleKey {
  return Object.prototype.hasOwnProperty.call(MODULE_SWITCHES, key);
}

/** The switch that covers a permission ('ar.invoice.create' → 'receivables'), or null for the core. */
export function moduleOfPermission(permission: string): ModuleKey | null {
  const prefix = permission.split('.')[0];
  for (const key of MODULE_KEYS) {
    if ((MODULE_SWITCHES[key] as readonly string[]).includes(prefix!)) return key;
  }
  return null;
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

/** SQL rows (switch, permission module) for joining against permission.module. */
export function moduleSwitchValuesSql(): string {
  const rows = MODULE_KEYS.flatMap((key) => MODULE_SWITCHES[key].map((m) => `('${key}', '${m}')`));
  return `(VALUES ${rows.join(', ')})`;
}
