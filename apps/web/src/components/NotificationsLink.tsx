'use client';

import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchUnreadCount } from '../lib/notifications';
import { AppLink } from './AppLink';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';

/** The header's bell: a link to /notifications with the number of unread notifications. */
export function NotificationsLink({ active = false, unread }: { active?: boolean; unread?: number }) {
  const { token } = useSession();
  const { t } = useLocale();
  const [fetched, setFetched] = useState<number | null>(null);

  useEffect(() => {
    if (unread !== undefined || !token) return;
    let cancelled = false;
    fetchUnreadCount(token).then((count) => { if (!cancelled) setFetched(count); }, () => { /* the badge is optional */ });
    return () => { cancelled = true; };
  }, [token, unread]);

  const count = unread ?? fetched ?? 0;
  const label = count > 0 ? t('notifications.unread', { count }) : t('notifications');
  return (
    <AppLink className={active ? 'header-icon active' : 'header-icon'} href="/notifications" aria-current={active ? 'page' : undefined}
      aria-label={label} title={label}>
      <Bell size={18} aria-hidden="true" />
      {count > 0 && <span className="badge" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
    </AppLink>
  );
}
