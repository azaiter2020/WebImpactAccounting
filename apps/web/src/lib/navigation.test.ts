import { describe, expect, it } from 'vitest';
import {
  breadcrumb, openGroupFor, screenHref, screenIcon, searchScreens, sectionOf, SECTIONS, settingsPanel, SETTINGS_CATEGORIES, visibleSections,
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
    // "Payments", "Payables ageing" and "Payroll" start with it; Receipts and Suppliers match only by keyword, in menu order.
    expect(labels(searchScreens(SECTIONS, 'pay'))).toEqual(['Payment reminders', 'Payments', 'Payment runs', 'Payables ageing', 'Payroll', 'Receipts', 'Suppliers', 'Prepayments & deferrals', 'Cash forecast']);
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

  it('still finds the screens that shared one by its old name', () => {
    expect(labels(searchScreens(SECTIONS, 'operations'))).toEqual(expect.arrayContaining(['Fixed assets', 'Payroll', 'Projects', 'Budgets', 'Tax summary']));
  });

  it('opens the group of the screen being shown', () => {
    expect(sectionOf('balance-sheet')).toBe('Reports');
    expect(sectionOf('notifications')).toBeNull();
    expect(openGroupFor('balance-sheet', 'Sales')).toBe('Reports');
    expect(openGroupFor('balance-sheet', null)).toBe('Reports');
  });

  it('leaves the open group as it is on a screen without a group that folds', () => {
    const pinned = SECTIONS.find((s) => s.pinned)!.links[0]!.key;
    for (const key of ['notifications', pinned]) {
      expect(openGroupFor(key, 'Sales')).toBe('Sales');
      expect(openGroupFor(key, null)).toBeNull();
    }
  });
});

describe('settings', () => {
  const settings = SECTIONS.find((s) => s.panel)!;

  it('has an icon for every screen of the section, once, and for the account screens', () => {
    const keys = SETTINGS_CATEGORIES.flatMap((c) => [...c.keys] as string[]);
    expect([...keys].sort()).toEqual([...settings.links.slice(1).map((l) => l.key), 'account', 'security'].sort());
    expect(settingsPanel(null).flatMap((c) => c.tiles).map((tile) => tile.key)).toEqual(keys);
  });

  it('shows only what the access opens; everyone has their own account', () => {
    expect(settingsPanel({ roles: [], permissions: [] }).map((c) => c.id)).toEqual(['account']);
    const some = settingsPanel({ roles: [], permissions: ['identity.user.read'] }).flatMap((c) => c.tiles.map((tile) => tile.key));
    expect(some).toContain('users');
    expect(some).not.toContain('audit');
  });

  it('leads back to the panel from its screens, and folds no group of its own', () => {
    expect(breadcrumb('users')).toEqual({ section: 'Settings', label: 'Users', href: '/settings' });
    expect(openGroupFor('users', 'Sales')).toBe('Sales');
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
