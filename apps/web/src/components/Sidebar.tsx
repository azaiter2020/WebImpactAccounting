'use client';

import { canOpen } from '../lib/access';
import { userName } from '../lib/session';
import { NotificationsLink } from './NotificationsLink';
import { useSession } from './SessionProvider';

const LINKS = [
  { key: 'journals', href: '/journals', label: 'Journals' },
  { key: 'ar', href: '/ar', label: 'Receivables' },
  { key: 'ar-invoices', href: '/ar/invoices', label: 'Customer invoices' },
  { key: 'ar-receipts', href: '/ar/receipts', label: 'Receipts' },
  { key: 'ap', href: '/ap', label: 'Payables' },
  { key: 'ap-invoices', href: '/ap/invoices', label: 'Supplier invoices' },
  { key: 'ap-payments', href: '/ap/payments', label: 'Payments' },
  { key: 'cash', href: '/cash', label: 'Cash' },
  { key: 'inventory', href: '/inventory', label: 'Inventory' },
  { key: 'phase4', href: '/phase4', label: 'Operations' },
  { key: 'phase5', href: '/phase5', label: 'Consolidation' },
  { key: 'periods', href: '/periods', label: 'Periods' },
  { key: 'fiscal-years', href: '/fiscal-years', label: 'Fiscal years' },
  { key: 'currencies', href: '/currencies', label: 'Currencies' },
  { key: 'exchange-rates', href: '/exchange-rates', label: 'Exchange rates' },
  { key: 'fx-revaluation', href: '/fx-revaluation', label: 'FX revaluation' },
  { key: 'users', href: '/users', label: 'Users' },
  { key: 'external-auditors', href: '/external-auditors', label: 'External auditors' },
  // Platform screens: shown only once the user's access is known to open them.
  { key: 'platform-rates', href: '/platform/exchange-rates', label: 'Shared rates (platform)', platform: true },
  { key: 'platform-currencies', href: '/platform/currencies', label: 'Currency catalogue (platform)', platform: true },
] as const;

export type SidebarKey = (typeof LINKS)[number]['key'] | 'notifications' | 'account';

/**
 * The app's navigation: the screens the user's current roles open (all of them until
 * those are known), plus the one being shown. `unread` overrides the notification badge
 * (the notifications page knows it already).
 */
export function Sidebar({ active, unread }: { active: SidebarKey; unread?: number }) {
  const { ready, session, signOut, access } = useSession();
  const links = LINKS.filter((link) => link.key === active || (canOpen(link.href, access) && (!('platform' in link) || access !== null)));
  return (
    <aside className="sidebar">
      <div className="brand">Impact ERP</div>
      <nav className="nav">
        {links.map((link) => (
          <a key={link.key} href={link.href} className={active === link.key ? 'active' : undefined}
            aria-current={active === link.key ? 'page' : undefined}>
            {link.label}
          </a>
        ))}
        <NotificationsLink active={active === 'notifications'} {...(unread === undefined ? {} : { unread })} />
      </nav>
      {ready && (
        <div className="session">
          {session?.user ? (
            <>
              <div title={session.user.email}>{userName(session.user)}</div>
              {session.companyName && <a href="/sign-in" title="Switch company">{session.companyName}</a>}
              <a href="/sign-in">{session.entityName ?? 'Choose an entity'}</a>
              <a href="/account/password" className={active === 'account' ? 'active' : undefined}
                aria-current={active === 'account' ? 'page' : undefined}>Change password</a>
              <button type="button" className="link" onClick={() => void signOut().then(() => globalThis.location.assign('/sign-in'))}>Sign out</button>
            </>
          ) : (
            <a href="/sign-in">{session ? 'Sign in (using the env token)' : 'Sign in'}</a>
          )}
        </div>
      )}
    </aside>
  );
}
