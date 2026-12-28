'use client';

import { useEffect, useState } from 'react';
import { errorText } from '../../lib/api-error';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import {
  afterRead, afterReadAll, fetchNotifications, kindLabel, markAllRead, markRead, notificationLink, notificationText, timeAgo,
  type Filter, type Notification, type NotificationList,
} from '../../lib/notifications';
import { TabList } from '../../components/TabList';

function LinkTo({ notification }: { notification: Notification }) {
  const { t } = useLocale();
  const link = notificationLink(notification);
  return link ? <AppLink className="notification-link" href={link.href}>{t(link.key)}</AppLink> : null;
}

export default function NotificationsPage() {
  const { token } = useSession();
  const { t, locale } = useLocale();
  const [filter, setFilter] = useState<Filter>('unread');
  const [list, setList] = useState<NotificationList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let current = true; // a slower answer for the previous tab must not replace this one
    setError('');
    fetchNotifications(token, filter).then(
      (loaded) => { if (current) setList(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('notif.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, filter, t]);

  async function read(id: string) {
    setError('');
    try {
      await markRead(token, id);
      setList((current) => (current ? afterRead(current, id, filter, new Date()) : current));
    } catch (e) {
      setError(errorText(e, t, t('notif.readFailed')));
    }
  }

  async function readAll() {
    setBusy(true);
    setError('');
    try {
      await markAllRead(token);
      setList((current) => (current ? afterReadAll(current, filter, new Date()) : current));
    } catch (e) {
      setError(errorText(e, t, t('notif.readAllFailed')));
    } finally {
      setBusy(false);
    }
  }

  const now = new Date();
  const unreadCount = list?.unreadCount ?? 0;

  return (
    <div className="shell">
      <Sidebar active="notifications" unread={unreadCount} />
      <main className="main">
        <PageHeader screen="notifications" title="Notifications" subtitle={unreadCount > 0 ? t('notifications.unreadSub', { count: unreadCount }) : t('page.notifications')} />
        <section className="panel">
          <div className="toolbar">
            <TabList className="tabs" aria-label={t('notif.show')}>
              {(['unread', 'all'] as const).map((which) => (
                <button key={which} type="button" role="tab" aria-selected={filter === which}
                  className={filter === which ? 'tab active' : 'tab'} onClick={() => setFilter(which)}>
                  {which === 'unread' ? t('notif.unreadTab') : t('notif.allTab')}
                </button>
              ))}
            </TabList>
            <button className="button secondary" type="button" onClick={() => void readAll()} disabled={!token || busy || unreadCount === 0}>
              {t('notif.readAll')}
            </button>
          </div>
          <SessionNotice needsEntity={false} />
          {error && <p className="error" role="alert">{error}</p>}
          {token && list && list.notifications.length === 0 && (
            <p className="empty">{filter === 'unread' ? t('notif.noneUnread') : t('notif.none')}</p>
          )}
          <ul className="notifications">
            {list?.notifications.map((n) => ({ n, words: notificationText(n, t, locale) })).map(({ n, words }) => (
              <li key={n.id} className={n.readAt ? 'notification' : 'notification unread'}>
                <div className="notification-head">
                  <span className="kind">{kindLabel(n.kind, t)}</span>
                  <time dateTime={n.updatedAt} title={new Date(n.updatedAt).toLocaleString()}>{timeAgo(n.updatedAt, now, locale)}</time>
                </div>
                <h3>{words.title}</h3>
                <p>{words.body}</p>
                <LinkTo notification={n} />
                {!n.readAt && (
                  <button className="link-button" type="button" onClick={() => void read(n.id)}>{t('notif.read')}</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
