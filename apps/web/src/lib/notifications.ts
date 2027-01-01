/** The signed-in user's in-app notifications (API: /api/v1/notifications). */

import { apiErrorOf, errorText, hasMessage, readApiError, type ApiError } from './api-error';
import { unitCount } from './approvals';
import { subjectHref } from './crm';
import type { Locale, MessageKey, Translate } from './i18n';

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

type Unit = 'minute' | 'hour' | 'day';
// After منذ the Arabic dual takes its oblique form.
const AR_DUAL_AFTER_SINCE: Record<Unit, string> = { minute: 'دقيقتين', hour: 'ساعتين', day: 'يومين' };
/** "3 days ago" / "منذ 3 أيام". */
export function ago(n: number, unit: Unit, locale: Locale = 'en'): string {
  if (locale !== 'ar') return `${unitCount(n, unit, locale)} ago`;
  return `منذ ${n === 2 ? AR_DUAL_AFTER_SINCE[unit] : unitCount(n, unit, locale)}`;
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago" (or in Arabic), or the date for anything older than a week. */
export function timeAgo(iso: string, now: Date, locale: Locale = 'en'): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  const unit = (n: number, one: Unit) => ago(n, one, locale);
  if (seconds < 60) return locale === 'ar' ? 'الآن' : 'just now';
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
  journal_auto_reversal_waiting: 'Journal reversal',
  expense_claim_sent_back: 'Expense claim',
  crm_follow_up: 'Follow-up',
};

/** The kind's name, in the reader's language when `t` is given and the catalogue has it. */
export function kindLabel(kind: string, t?: Translate): string {
  const key = `notif.kind.${kind}`;
  if (t && hasMessage(key)) return t(key);
  return KIND_LABELS[kind] ?? kind.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

const PERIOD_KINDS = ['period_close_reminder', 'period_reopen_request', 'period_reopen_decision'];

/** Where a notification leads in the app, if anywhere; `key` names the link's words in the catalogue. */
export function notificationLink(n: Pick<Notification, 'kind' | 'data'>): { href: string; label: string; key: MessageKey } | null {
  const templateId = n.data['recurringJournalId'];
  if (n.kind === 'recurring_journal_paused' && typeof templateId === 'string' && /^[0-9a-f-]{36}$/i.test(templateId)) {
    return { href: `/journals/recurring?id=${templateId}`, label: 'Open recurring journal', key: 'notif.link.recurringJournal' };
  }
  const journalId = n.data['journalId'];
  if (n.kind === 'journal_auto_reversal_waiting' && typeof journalId === 'string' && /^[0-9a-f-]{36}$/i.test(journalId)) {
    return { href: `/journals?id=${journalId}`, label: 'Open journal', key: 'notif.link.journal' };
  }
  const claimId = n.data['claimId'];
  if (n.kind === 'expense_claim_sent_back' && typeof claimId === 'string' && /^[0-9a-f-]{36}$/i.test(claimId)) {
    return { href: `/ap/expense-claims?id=${claimId}`, label: 'Open expense claim', key: 'notif.link.expenseClaim' };
  }
  if (n.kind === 'crm_follow_up') {
    for (const type of ['lead', 'opportunity', 'customer'] as const) {
      const id = n.data[`${type}Id`];
      if (typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) return { href: subjectHref({ type, id }), label: 'Open it', key: 'notif.link.followUp' };
    }
    return null;
  }
  const invoiceTemplateId = n.data['recurringInvoiceId'];
  if (n.kind === 'recurring_invoice_paused' && typeof invoiceTemplateId === 'string' && /^[0-9a-f-]{36}$/i.test(invoiceTemplateId)) {
    return { href: `/${n.data['kind'] === 'ap' ? 'ap' : 'ar'}/recurring?id=${invoiceTemplateId}`, label: 'Open recurring invoice', key: 'notif.link.recurringInvoice' };
  }
  const periodId = n.data['periodId'];
  if (!PERIOD_KINDS.includes(n.kind) || typeof periodId !== 'string' || !/^[0-9a-f-]{36}$/i.test(periodId)) return null;
  return n.kind === 'period_reopen_request'
    ? { href: `/periods#period-${periodId}`, label: 'Review request', key: 'notif.link.review' }
    : { href: `/periods#period-${periodId}`, label: 'View period', key: 'notif.link.period' };
}

// ---------- The notice in the reader's language ----------

const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
/** A label from the catalogue (prefix + value), or the value itself. */
const labelled = (t: Translate, prefix: string, value: string) => { const key = prefix + value; return hasMessage(key) ? t(key) : value; };
const stateOf = (t: Translate, state: string) => labelled(t, 'state.', state).toLowerCase();

/**
 * A notification's title and body worded in the reader's language from the facts it carries;
 * one written before it carried them (or of a kind not known here) keeps the server's English.
 */
export function notificationText(n: Pick<Notification, 'kind' | 'data' | 'title' | 'body'>, t: Translate, locale: Locale = 'en'): { title: string; body: string } {
  const d = n.data;
  const stored = { title: n.title, body: n.body };
  if (n.kind === 'period_close_reminder') {
    const pending = d['pendingJournals'] as { draft?: unknown; submitted?: unknown; approved?: unknown } | undefined;
    if (!text(d['periodName']) || !text(d['entityName']) || !text(d['endDate']) || !text(d['state']) || !whole(d['daysOverdue']) || !pending) return stored;
    // A period with no name of its own is named by its number in the reader's words.
    const period = d['periodNamed'] === false && whole(d['periodNumber']) ? t('notif.periodN', { n: d['periodNumber'] }) : d['periodName'];
    const parts = [
      whole(pending.draft) && pending.draft > 0 ? t('notif.close.drafts', { n: pending.draft }) : '',
      whole(pending.submitted) && pending.submitted > 0 ? t('notif.close.submitted', { n: pending.submitted }) : '',
      whole(pending.approved) && pending.approved > 0 ? t('notif.close.approved', { n: pending.approved }) : '',
    ].filter(Boolean);
    const remaining = d['checklistRemaining'];
    const body = [
      t('notif.close.body', { period, date: d['endDate'], ago: d['daysOverdue'] === 0 ? t('notif.close.today') : ago(d['daysOverdue'], 'day', locale), state: stateOf(t, d['state']) }),
      parts.length ? t('notif.close.journals', { list: parts.join(t('per.sep')) }) : t('notif.close.allPosted'),
      !whole(remaining) ? '' : remaining === 0 ? t('notif.close.checklistDone') : t('notif.close.checklistLeft', { n: remaining }),
    ].filter(Boolean).join(' ');
    return { title: t('notif.close.title', { period, entity: d['entityName'] }), body };
  }
  if (n.kind === 'period_reopen_request') {
    const needed = d['outstanding'];
    if (!text(d['periodName']) || !whole(d['fiscalYear']) || !text(d['fromState']) || !text(d['toState']) || !text(d['reason']) || !Array.isArray(needed)) return stored;
    const period = `${d['periodName']} ${d['fiscalYear']}`;
    return {
      title: t('notif.reopen.title', { period }),
      body: t('notif.reopen.body', {
        who: text(d['requestedBy']) ? d['requestedBy'] : t('notif.someone'), period,
        from: stateOf(t, d['fromState']), to: stateOf(t, d['toState']), reason: d['reason'],
        needed: needed.map((c) => labelled(t, 'cap.', String(c))).join(t('per.sep')),
      }),
    };
  }
  if (n.kind === 'period_reopen_decision') {
    const status = d['status'];
    if (!text(d['periodName']) || !whole(d['fiscalYear']) || !text(d['toState']) || !['APPROVED', 'REJECTED', 'CANCELLED'].includes(String(status))) return stored;
    const period = `${d['periodName']} ${d['fiscalYear']}`;
    const note = text(d['note']) ? d['note'] : '';
    return {
      title: t('notif.decision.title', { period, status: labelled(t, 'reostatus.', String(status)) }),
      body: status === 'APPROVED' ? t('notif.decision.approved', { period, to: stateOf(t, d['toState']) })
        : status === 'REJECTED' ? t('notif.decision.rejected', { period, who: text(d['resolvedBy']) ? d['resolvedBy'] : t('notif.someone'), note })
          : t('notif.decision.cancelled', { period, note }),
    };
  }
  if (n.kind === 'expense_claim_sent_back') {
    if (!text(d['number']) || !text(d['reason'])) return stored;
    return { title: t('notif.claimSentBack.title', { number: d['number'] }), body: t('notif.claimSentBack.body', { employee: text(d['employee']) ? d['employee'] : '—', reason: d['reason'] }) };
  }
  if (n.kind === 'crm_follow_up') {
    if (!text(d['summary']) || !text(d['name']) || !text(d['day'])) return stored;
    return { title: t('notif.followUp.title', { what: d['summary'] }), body: t('notif.followUp.body', { name: d['name'], date: d['day'] }) };
  }
  if (n.kind === 'journal_auto_reversal_waiting') {
    if (!text(d['number']) || !text(d['date']) || !text(d['error'])) return stored;
    const details = d['errorDetails'] && typeof d['errorDetails'] === 'object' ? d['errorDetails'] : undefined;
    const worded = errorText(apiErrorOf({ code: d['errorCode'], details }, d['error']), t, d['error']);
    const why = /\{\w+\}/.test(worded) ? d['error'] : worded;
    return { title: t('notif.autoReversal.title', { number: d['number'] }), body: t('notif.autoReversal.body', { date: d['date'], why }) };
  }
  if (n.kind === 'recurring_journal_paused' || n.kind === 'recurring_invoice_paused') {
    if (!text(d['code']) || !text(d['date']) || !text(d['error'])) return stored;
    const details = d['errorDetails'] && typeof d['errorDetails'] === 'object' ? d['errorDetails'] : undefined;
    // The refusal in the reader's words, unless those need a detail it did not carry.
    const worded = errorText(apiErrorOf({ code: d['errorCode'], details }, d['error']), t, d['error']);
    const why = /\{\w+\}/.test(worded) ? d['error'] : worded;
    if (n.kind === 'recurring_journal_paused') {
      return { title: t('notif.recurringJournal.title', { code: d['code'] }), body: t('notif.recurringJournal.body', { date: d['date'], why }) };
    }
    return {
      title: t(d['kind'] === 'ap' ? 'notif.recurringInvoice.titleAp' : 'notif.recurringInvoice.titleAr', { code: d['code'] }),
      body: t('notif.recurringInvoice.body', { date: d['date'], why }),
    };
  }
  return stored;
}
