import { describe, expect, it } from 'vitest';
import { breadcrumb, screenIcon, searchScreens, SECTIONS, visibleSections } from './navigation';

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
    // "Payments" starts with it; Receipts, Suppliers and Operations match only by keyword, in menu order.
    expect(labels(searchScreens(SECTIONS, 'pay'))).toEqual(['Payments', 'Receipts', 'Suppliers', 'Operations']);
    // "Balance sheet" starts with it; "Trial balance" has a word that does.
    expect(labels(searchScreens(SECTIONS, 'balance'))).toEqual(['Balance sheet', 'Trial balance']);
    expect(labels(searchScreens(SECTIONS, 'invoices'))).toEqual(['Customer invoices', 'Supplier invoices']);
    expect(labels(searchScreens(SECTIONS, 'p&l'))).toEqual(['Profit and loss']);
  });

  it('needs every word to match, in any field', () => {
    expect(labels(searchScreens(SECTIONS, 'supplier inv'))).toEqual(['Supplier invoices']);
    expect(labels(searchScreens(SECTIONS, 'reports tb'))).toEqual(['Trial balance']);
    expect(searchScreens(SECTIONS, 'zzz')).toEqual([]);
  });
});

describe('screenIcon', () => {
  it('gives the menu icon of a screen, and icons for screens outside the menu', () => {
    const journals = SECTIONS.flatMap((s) => s.links).find((l) => l.key === 'journals')!;
    expect(screenIcon('journals')).toBe(journals.icon);
    expect(screenIcon('notifications')).not.toBe(screenIcon('account'));
  });
});
