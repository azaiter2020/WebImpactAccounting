/** The signed-in user's in-app notifications (API: /api/v1/notifications). */

import { readApiError, type ApiError } from './api-error';

export type Notification = {
  id: string;
  kind: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  legalEntityId: string | null;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type NotificationList = { notifications: Notification[]; unreadCount: number };

export type Filter = 'all' | 'unread';

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);

export async function fetchNotifications(token: string, filter: Filter, fetcher: Fetch = fetch): Promise<NotificationList> {
  const query = filter === 'unread' ? '?unread=true&limit=200' : '?limit=200';
  const response = await fetcher(`/api/v1/notifications${query}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load notifications');
  return response.json();
}

export async function fetchUnreadCount(token: string, fetcher: Fetch = fetch): Promise<number> {
  const response = await fetcher('/api/v1/notifications?unread=true&limit=1', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load notifications');
  return (await response.json()).unreadCount;
}

export async function markRead(token: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/v1/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to mark the notification as read');
}

export async function markAllRead(token: string, fetcher: Fetch = fetch): Promise<number> {
  const response = await fetcher('/api/v1/notifications/read-all', { method: 'POST', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to mark notifications as read');
  return (await response.json()).updated;
}

/** The list after one notification was read: it is dropped from the unread view, stamped in the full view. */
export function afterRead(list: NotificationList, id: string, filter: Filter, now: Date): NotificationList {
  const target = list.notifications.find((n) => n.id === id);
  if (!target || target.readAt) return list;
  return {
    notifications: filter === 'unread'
      ? list.notifications.filter((n) => n.id !== id)
      : list.notifications.map((n) => (n.id === id ? { ...n, readAt: now.toISOString() } : n)),
    unreadCount: Math.max(0, list.unreadCount - 1),
  };
}

export function afterReadAll(list: NotificationList, filter: Filter, now: Date): NotificationList {
  return {
    notifications: filter === 'unread' ? [] : list.notifications.map((n) => (n.readAt ? n : { ...n, readAt: now.toISOString() })),
    unreadCount: 0,
  };
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago", or the date for anything older than a week. */
export function timeAgo(iso: string, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'} ago`;
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return unit(Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return unit(Math.floor(seconds / 3600), 'hour');
  if (seconds < 7 * 86_400) return unit(Math.floor(seconds / 86_400), 'day');
  return iso.slice(0, 10);
}

const KIND_LABELS: Record<string, string> = {
  period_close_reminder: 'Period close',
  period_reopen_request: 'Reopen approval',
  period_reopen_decision: 'Reopen request',
  recurring_journal_paused: 'Recurring journal',
  recurring_invoice_paused: 'Recurring invoice',
};

export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

const PERIOD_KINDS = ['period_close_reminder', 'period_reopen_request', 'period_reopen_decision'];

/** Where a notification leads in the app, if anywhere. */
export function notificationLink(n: Pick<Notification, 'kind' | 'data'>): { href: string; label: string } | null {
  const templateId = n.data['recurringJournalId'];
  if (n.kind === 'recurring_journal_paused' && typeof templateId === 'string' && /^[0-9a-f-]{36}$/i.test(templateId)) {
    return { href: `/journals/recurring?id=${templateId}`, label: 'Open recurring journal' };
  }
  const invoiceTemplateId = n.data['recurringInvoiceId'];
  if (n.kind === 'recurring_invoice_paused' && typeof invoiceTemplateId === 'string' && /^[0-9a-f-]{36}$/i.test(invoiceTemplateId)) {
    return { href: `/${n.data['kind'] === 'ap' ? 'ap' : 'ar'}/recurring?id=${invoiceTemplateId}`, label: 'Open recurring invoice' };
  }
  const periodId = n.data['periodId'];
  if (!PERIOD_KINDS.includes(n.kind) || typeof periodId !== 'string' || !/^[0-9a-f-]{36}$/i.test(periodId)) return null;
  return { href: `/periods#period-${periodId}`, label: n.kind === 'period_reopen_request' ? 'Review request' : 'View period' };
}
