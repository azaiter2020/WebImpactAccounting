'use client';

import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchUnreadCount } from '../lib/notifications';
import { useSession } from './SessionProvider';

/** Sidebar link to /notifications with the number of unread notifications. */
export function NotificationsLink({ active = false, unread }: { active?: boolean; unread?: number }) {
  const { token } = useSession();
  const [fetched, setFetched] = useState<number | null>(null);

  useEffect(() => {
    if (unread !== undefined || !token) return;
    let cancelled = false;
    fetchUnreadCount(token).then((count) => { if (!cancelled) setFetched(count); }, () => { /* the badge is optional */ });
    return () => { cancelled = true; };
  }, [token, unread]);

  const count = unread ?? fetched ?? 0;
  return (
    <a className={active ? 'active' : undefined} href="/notifications" aria-current={active ? 'page' : undefined}>
      <Bell size={17} aria-hidden="true" />
      <span className="nav-label">Notifications</span>
      {count > 0 && <span className="badge" aria-label={`${count} unread`}>{count > 99 ? '99+' : count}</span>}
    </a>
  );
}
