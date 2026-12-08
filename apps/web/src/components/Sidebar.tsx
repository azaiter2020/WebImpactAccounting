'use client';

import { NotificationsLink } from './NotificationsLink';

const LINKS = [
  { key: 'ar', href: '/ar', label: 'Receivables' },
  { key: 'ap', href: '/ap', label: 'Payables' },
  { key: 'cash', href: '/cash', label: 'Cash' },
  { key: 'inventory', href: '/inventory', label: 'Inventory' },
  { key: 'phase4', href: '/phase4', label: 'Operations' },
  { key: 'phase5', href: '/phase5', label: 'Consolidation' },
  { key: 'periods', href: '/periods', label: 'Periods' },
  { key: 'fiscal-years', href: '/fiscal-years', label: 'Fiscal years' },
  { key: 'external-auditors', href: '/external-auditors', label: 'External auditors' },
] as const;

export type SidebarKey = (typeof LINKS)[number]['key'] | 'notifications';

/** The app's navigation. `unread` overrides the notification badge (the notifications page knows it already). */
export function Sidebar({ active, unread }: { active: SidebarKey; unread?: number }) {
  return (
    <aside className="sidebar">
      <div className="brand">Impact ERP</div>
      <nav className="nav">
        {LINKS.map((link) => (
          <a key={link.key} href={link.href} className={active === link.key ? 'active' : undefined}
            aria-current={active === link.key ? 'page' : undefined}>
            {link.label}
          </a>
        ))}
        <NotificationsLink active={active === 'notifications'} {...(unread === undefined ? {} : { unread })} />
      </nav>
    </aside>
  );
}
