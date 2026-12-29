import { describe, expect, it } from 'vitest';
import {
  breadcrumb, parseClosedGroups, screenHref, screenIcon, searchScreens, sectionOf, SECTIONS, serializeClosedGroups, visibleSections, withActiveOpen,
} from './navigation';

const labels = (matches: { link: { label: string } }[]) => matches.map((m) => m.link.label);

describe('visibleSections', () => {
  it('shows every tenant screen but no platform screen until access is known', () => {
    const sections = visibleSections('journals', null);
    expect(sections.map((s) => s.title)).not.toContain('Platform');
    expect(sections.flatMap((s) => s.links).length).toBe(SECTIONS.flatMap((s) => s.links).filter((l) => !l.platform).length);
  });

  it('keeps only what the access opens, plus the current screen, and drops empty sections', () => {
    const access = { roles: ['general_accountant'], permissions: ['accounting.journal.read'] };
    const sections = visibleSections('trial-balance', access);
    const keys = sections.flatMap((s) => s.links.map((l) => l.key));
    expect(keys).toContain('journals');
    expect(keys).toContain('trial-balance');
    expect(keys).not.toContain('users');
    expect(sections.every((s) => s.links.length > 0)).toBe(true);
  });
});

describe('breadcrumb', () => {
  it('names the section and the screen', () => {
    expect(breadcrumb('balance-sheet')).toEqual({ section: 'Reports', label: 'Balance sheet' });
    expect(breadcrumb('notifications')).toEqual({ section: 'Workspace', label: 'Notifications' });
    expect(breadcrumb('nowhere')).toBeNull();
  });
});

describe('searchScreens', () => {
  it('lists every screen for an empty query', () => {
    expect(searchScreens(SECTIONS, '  ')).toHaveLength(SECTIONS.flatMap((s) => s.links).length);
  });

  it('ranks a label prefix before a word prefix before a keyword match', () => {
    // "Payments" and "Payables ageing" start with it; "payroll" is a word of the assets screen; Receipts and Suppliers match only by keyword, in menu order.
    expect(labels(searchScreens(SECTIONS, 'pay'))).toEqual(['Payment reminders', 'Payments', 'Payment runs', 'Payables ageing', 'Assets, payroll & projects', 'Receipts', 'Suppliers', 'Prepayments & deferrals', 'Cash forecast']);
    // "Balance sheet" starts with it; "Opening balances" and "Trial balance" have a word that does; the general ledger shows running balances.
    expect(labels(searchScreens(SECTIONS, 'balance'))).toEqual(['Balance sheet', 'Opening balances', 'Trial balance', 'General ledger']);
    expect(labels(searchScreens(SECTIONS, 'invoices'))).toEqual(['Customer invoices', 'Recurring invoices', 'Supplier invoices', 'Recurring supplier invoices']);
    expect(labels(searchScreens(SECTIONS, 'p&l'))).toEqual(['Profit and loss']);
  });

  it('needs every word to match, in any field', () => {
    expect(labels(searchScreens(SECTIONS, 'supplier inv'))).toEqual(['Supplier invoices', 'Recurring supplier invoices']);
    expect(labels(searchScreens(SECTIONS, 'reports tb'))).toEqual(['Trial balance']);
    expect(searchScreens(SECTIONS, 'zzz')).toEqual([]);
  });
});

describe('menu groups', () => {
  it('pins Overview and Approvals first, with no header, and gives every other group an icon', () => {
    const [first, ...rest] = SECTIONS;
    expect(first!.pinned).toBe(true);
    expect(first!.links.map((l) => l.key)).toEqual(['overview', 'approvals']);
    expect(rest.every((s) => !s.pinned && Boolean(s.icon))).toBe(true);
    expect(new Set(rest.map((s) => s.icon)).size).toBe(rest.length);
  });

  it('still finds the assets screen by its old name', () => {
    expect(labels(searchScreens(SECTIONS, 'operations'))).toContain('Assets, payroll & projects');
  });

  it('reads the closed groups kept in the browser, ignoring anything unreadable', () => {
    expect(parseClosedGroups(null).size).toBe(0);
    expect(parseClosedGroups('not json').size).toBe(0);
    expect(parseClosedGroups('{"a":1}').size).toBe(0);
    expect([...parseClosedGroups('["Sales", 3, "Reports"]')]).toEqual(['Sales', 'Reports']);
  });

  it('keeps the closed groups in menu order', () => {
    expect(serializeClosedGroups(new Set(['Reports', 'Sales']))).toBe('["Sales","Reports"]');
  });

  it('opens the group of the screen being shown', () => {
    expect(sectionOf('balance-sheet')).toBe('Reports');
    expect(sectionOf('notifications')).toBeNull();
    expect([...withActiveOpen(new Set(['Sales', 'Reports']), 'balance-sheet')]).toEqual(['Sales']);
    expect([...withActiveOpen(new Set(['Sales']), 'notifications')]).toEqual(['Sales']);
  });
});

describe('screenIcon', () => {
  it('gives the menu icon of a screen, and icons for screens outside the menu', () => {
    const journals = SECTIONS.flatMap((s) => s.links).find((l) => l.key === 'journals')!;
    expect(screenIcon('journals')).toBe(journals.icon);
    expect(screenIcon('notifications')).not.toBe(screenIcon('account'));
  });
});

describe('screenHref', () => {
  it('gives the address of a screen in the menu, and null for others', () => {
    expect(screenHref('manufacturing')).toBe('/manufacturing');
    expect(screenHref('platform-tenants')).toBe('/platform/tenants');
    expect(screenHref('account')).toBeNull();
  });
});
