import { canOpen, type Access } from './access';

/** The screens that were tabs of /phase4, by the name its address gave them, in the order the tabs had. */
const FORMER_TABS: Record<string, string> = { assets: '/assets', tax: '/tax', payroll: '/payroll', projects: '/projects', budgets: '/budgets' };

/** Where an old /phase4 address leads: the tab it names, else the first the reader may open, with the record it asks for. */
export function formerTabHref(params: globalThis.URLSearchParams, access: Access | null): string {
  const named = params.get('section') ?? '';
  const all = Object.values(FORMER_TABS);
  const href = (Object.hasOwn(FORMER_TABS, named) ? FORMER_TABS[named] : undefined) ?? all.find((h) => canOpen(h, access)) ?? all[0]!;
  const rest = new globalThis.URLSearchParams(params);
  rest.delete('section');
  const query = rest.toString();
  return query ? `${href}?${query}` : href;
}
