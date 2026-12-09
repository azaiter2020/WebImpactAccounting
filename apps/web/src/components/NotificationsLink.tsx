'use client';

import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchUnreadCount } from '../lib/notifications';
import { useSession } from './SessionProvider';

/** The header's bell: a link to /notifications with the number of unread notifications. */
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
  const label = count > 0 ? `Notifications, ${count} unread` : 'Notifications';
  return (
    <a className={active ? 'header-icon active' : 'header-icon'} href="/notifications" aria-current={active ? 'page' : undefined}
      aria-label={label} title={label}>
      <Bell size={18} aria-hidden="true" />
      {count > 0 && <span className="badge" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
    </a>
  );
}
