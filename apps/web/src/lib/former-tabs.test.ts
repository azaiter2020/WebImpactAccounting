import { describe, expect, it } from 'vitest';
import { formerTabHref } from './former-tabs';

describe('formerTabHref', () => {
  it('leads an old address to the screen of its tab, with the record it asks for', () => {
    expect(formerTabHref(new globalThis.URLSearchParams('section=payroll&run=r1'), null)).toBe('/payroll?run=r1');
    expect(formerTabHref(new globalThis.URLSearchParams('section=projects&time=p1&from=2026-06-01'), null)).toBe('/projects?time=p1&from=2026-06-01');
    expect(formerTabHref(new globalThis.URLSearchParams('section=tax'), null)).toBe('/tax');
  });

  it('opens the first screen the reader may open when no tab is named', () => {
    expect(formerTabHref(new globalThis.URLSearchParams(), { roles: [], permissions: ['payroll.run.read', 'budget.read'] })).toBe('/payroll');
    expect(formerTabHref(new globalThis.URLSearchParams('section=toString'), { roles: [], permissions: [] })).toBe('/assets');
  });
});
