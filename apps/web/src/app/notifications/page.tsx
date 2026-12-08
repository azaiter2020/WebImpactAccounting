'use client';

import { useEffect, useState } from 'react';
import { NotificationsLink } from '../../components/NotificationsLink';
import {
  afterRead, afterReadAll, fetchNotifications, kindLabel, markAllRead, markRead, timeAgo,
  type Filter, type NotificationList,
} from '../../lib/notifications';

export default function NotificationsPage() {
  const token = process.env['NEXT_PUBLIC_API_TOKEN'] || '';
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
      (e: unknown) => { if (current) setError(e instanceof Error ? e.message : 'Unable to load notifications'); },
    );
    return () => { current = false; };
  }, [token, filter]);

  async function read(id: string) {
    setError('');
    try {
      await markRead(token, id);
      setList((current) => (current ? afterRead(current, id, filter, new Date()) : current));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to mark the notification as read');
    }
  }

  async function readAll() {
    setBusy(true);
    setError('');
    try {
      await markAllRead(token);
      setList((current) => (current ? afterReadAll(current, filter, new Date()) : current));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to mark notifications as read');
    } finally {
      setBusy(false);
    }
  }

  const now = new Date();
  const unreadCount = list?.unreadCount ?? 0;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Impact ERP</div>
        <nav className="nav">
          <a href="/ar">Receivables</a>
          <a href="/ap">Payables</a>
          <a href="/cash">Cash</a>
          <a href="/inventory">Inventory</a>
          <a href="/phase4">Operations</a>
          <a href="/phase5">Consolidation</a>
          <NotificationsLink active unread={unreadCount} />
        </nav>
      </aside>
      <main className="main">
        <div className="topbar">
          <h1>Notifications</h1>
          <span className="status">{unreadCount} unread</span>
        </div>
        <section className="panel">
          <div className="toolbar">
            <div className="tabs" role="tablist" aria-label="Show">
              {(['unread', 'all'] as const).map((which) => (
                <button key={which} type="button" role="tab" aria-selected={filter === which}
                  className={filter === which ? 'tab active' : 'tab'} onClick={() => setFilter(which)}>
                  {which === 'unread' ? 'Unread' : 'All'}
                </button>
              ))}
            </div>
            <button className="button secondary" type="button" onClick={() => void readAll()} disabled={!token || busy || unreadCount === 0}>
              Mark all as read
            </button>
          </div>
          {!token && <p className="error">Set NEXT_PUBLIC_API_TOKEN to use this screen.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          {token && list && list.notifications.length === 0 && (
            <p className="empty">{filter === 'unread' ? 'You have no unread notifications.' : 'You have no notifications.'}</p>
          )}
          <ul className="notifications">
            {list?.notifications.map((n) => (
              <li key={n.id} className={n.readAt ? 'notification' : 'notification unread'}>
                <div className="notification-head">
                  <span className="kind">{kindLabel(n.kind)}</span>
                  <time dateTime={n.updatedAt} title={new Date(n.updatedAt).toLocaleString()}>{timeAgo(n.updatedAt, now)}</time>
                </div>
                <h3>{n.title}</h3>
                <p>{n.body}</p>
                {!n.readAt && (
                  <button className="link-button" type="button" onClick={() => void read(n.id)}>Mark as read</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
