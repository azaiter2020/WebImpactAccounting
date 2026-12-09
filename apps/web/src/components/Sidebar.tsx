'use client';

import {
  ArrowLeftRight, BookOpen, ChartColumn, ChartLine, Scale, Boxes, Briefcase, Building2, CalendarDays, CalendarRange, ChevronsUpDown, Coins, Contact,
  FileInput, FileOutput, Globe, HandCoins, KeyRound, Landmark, Layers, ListTree, LogIn, LogOut, Network, ShieldCheck, TrendingUp, Truck,
  Users, Wallet, Waves, type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, type ComponentRef } from 'react';
import { canOpen } from '../lib/access';
import { userInitials, userName } from '../lib/session';
import { NotificationsLink } from './NotificationsLink';
import { useSession } from './SessionProvider';

interface NavLink { key: string; href: string; label: string; icon: LucideIcon; platform?: true }

const SECTIONS: readonly { title: string; links: readonly NavLink[] }[] = [
  {
    title: 'Sales',
    links: [
      { key: 'ar', href: '/ar', label: 'Customers', icon: Contact },
      { key: 'ar-invoices', href: '/ar/invoices', label: 'Customer invoices', icon: FileOutput },
      { key: 'ar-receipts', href: '/ar/receipts', label: 'Receipts', icon: HandCoins },
    ],
  },
  {
    title: 'Purchases',
    links: [
      { key: 'ap', href: '/ap', label: 'Suppliers', icon: Truck },
      { key: 'ap-invoices', href: '/ap/invoices', label: 'Supplier invoices', icon: FileInput },
      { key: 'ap-payments', href: '/ap/payments', label: 'Payments', icon: Wallet },
    ],
  },
  {
    title: 'Accounting',
    links: [
      { key: 'accounts', href: '/accounts', label: 'Chart of accounts', icon: ListTree },
      { key: 'journals', href: '/journals', label: 'Journals', icon: BookOpen },
      { key: 'fx-revaluation', href: '/fx-revaluation', label: 'FX revaluation', icon: TrendingUp },
      { key: 'phase5', href: '/phase5', label: 'Consolidation', icon: Network },
    ],
  },
  {
    title: 'Reports',
    links: [
      { key: 'trial-balance', href: '/reports/trial-balance', label: 'Trial balance', icon: Scale },
      { key: 'balance-sheet', href: '/reports/balance-sheet', label: 'Balance sheet', icon: Layers },
      { key: 'profit-and-loss', href: '/reports/profit-and-loss', label: 'Profit and loss', icon: ChartColumn },
      { key: 'cash-flow', href: '/reports/cash-flow', label: 'Cash flow', icon: Waves },
      { key: 'changes-in-equity', href: '/reports/changes-in-equity', label: 'Changes in equity', icon: ChartLine },
    ],
  },
  {
    title: 'Operations',
    links: [
      { key: 'cash', href: '/cash', label: 'Cash', icon: Landmark },
      { key: 'inventory', href: '/inventory', label: 'Inventory', icon: Boxes },
      { key: 'phase4', href: '/phase4', label: 'Operations', icon: Briefcase },
    ],
  },
  {
    title: 'Period close',
    links: [
      { key: 'periods', href: '/periods', label: 'Periods', icon: CalendarDays },
      { key: 'fiscal-years', href: '/fiscal-years', label: 'Fiscal years', icon: CalendarRange },
    ],
  },
  {
    title: 'Settings',
    links: [
      { key: 'currencies', href: '/currencies', label: 'Currencies', icon: Coins },
      { key: 'exchange-rates', href: '/exchange-rates', label: 'Exchange rates', icon: ArrowLeftRight },
      { key: 'users', href: '/users', label: 'Users', icon: Users },
      { key: 'external-auditors', href: '/external-auditors', label: 'External auditors', icon: ShieldCheck },
    ],
  },
  {
    // Platform screens: shown only once the user's access is known to open them.
    title: 'Platform',
    links: [
      { key: 'platform-rates', href: '/platform/exchange-rates', label: 'Shared rates', icon: Globe, platform: true },
      { key: 'platform-currencies', href: '/platform/currencies', label: 'Currency catalogue', icon: Coins, platform: true },
    ],
  },
];

export type SidebarKey =
  | 'ar' | 'ar-invoices' | 'ar-receipts' | 'ap' | 'ap-invoices' | 'ap-payments'
  | 'accounts' | 'journals' | 'fx-revaluation' | 'phase5' | 'cash' | 'inventory' | 'phase4'
  | 'trial-balance' | 'balance-sheet' | 'profit-and-loss' | 'cash-flow' | 'changes-in-equity'
  | 'periods' | 'fiscal-years' | 'currencies' | 'exchange-rates' | 'users' | 'external-auditors'
  | 'platform-rates' | 'platform-currencies' | 'notifications' | 'account';

/**
 * The app's navigation, grouped by area: the screens the user's current roles open (all
 * of them until those are known), plus the one being shown. `unread` overrides the
 * notification badge (the notifications page knows it already).
 */
export function Sidebar({ active, unread }: { active: SidebarKey; unread?: number }) {
  const { ready, session, signOut, access } = useSession();
  const visible = (link: NavLink) => link.key === active || (canOpen(link.href, access) && (!link.platform || access !== null));
  const sections = SECTIONS
    .map((section) => ({ ...section, links: section.links.filter(visible) }))
    .filter((section) => section.links.length > 0);
  const user = session?.user;
  // Keep the current screen's link in view when the menu is taller than the window.
  const navRef = useRef<ComponentRef<'nav'>>(null);
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, sections.length]);
  const notifications = <NotificationsLink active={active === 'notifications'} {...(unread === undefined ? {} : { unread })} />;

  return (
    <aside className="sidebar">
      <a className="brand" href="/">
        <span className="brand-mark" aria-hidden="true">I</span>
        <span>Impact ERP<small>Finance &amp; accounting</small></span>
      </a>

      {ready && user && (
        <a className="workspace" href="/sign-in" title="Switch company or legal entity">
          <Building2 size={18} aria-hidden="true" />
          <span className="workspace-text">
            <strong>{session.entityName ?? 'Choose an entity'}</strong>
            {session.companyName && <span>{session.companyName}</span>}
          </span>
          <ChevronsUpDown size={16} aria-hidden="true" />
        </a>
      )}

      <nav className="nav" aria-label="Main" ref={navRef}>
        {sections.map((section) => (
          <div key={section.title} role="group" aria-label={section.title} style={{ display: 'contents' }}>
            <div className="nav-section" aria-hidden="true">{section.title}</div>
            {section.links.map((link) => {
              const Icon = link.icon;
              const current = active === link.key;
              return (
                <a key={link.key} href={link.href} className={current ? 'active' : undefined} aria-current={current ? 'page' : undefined}>
                  <Icon size={17} aria-hidden="true" />
                  <span className="nav-label">{link.label}</span>
                </a>
              );
            })}
          </div>
        ))}
      </nav>

      {ready && (
        <div className="session">
          {notifications}
          {user ? (
            <>
              <a href="/account/password" className={active === 'account' ? 'active' : undefined}
                aria-current={active === 'account' ? 'page' : undefined}>
                <KeyRound size={17} aria-hidden="true" /><span className="nav-label">Change password</span>
              </a>
              <div className="user-card" title={user.email}>
                <span className="avatar" aria-hidden="true">{userInitials(user)}</span>
                <span className="user-card-text">
                  <strong>{userName(user)}</strong>
                  <span>{user.email}</span>
                </span>
                <button type="button" className="link sign-out" title="Sign out" aria-label="Sign out"
                  onClick={() => void signOut().then(() => globalThis.location.assign('/sign-in'))}>
                  <LogOut size={17} aria-hidden="true" />
                </button>
              </div>
            </>
          ) : (
            <a href="/sign-in">
              <LogIn size={17} aria-hidden="true" />
              <span className="nav-label">{session ? 'Sign in (using the env token)' : 'Sign in'}</span>
            </a>
          )}
        </div>
      )}
    </aside>
  );
}
