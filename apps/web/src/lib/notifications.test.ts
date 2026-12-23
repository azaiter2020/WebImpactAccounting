import { describe, expect, it, vi } from 'vitest';
import {
  afterRead, afterReadAll, fetchNotifications, fetchUnreadCount, kindLabel, markAllRead, markRead, notificationLink, notificationText, timeAgo,
  type Notification, type NotificationList,
} from './notifications';
import { translate, type Locale, type Translate } from './i18n';

const tr = (locale: Locale): Translate => ((key: string, vars?: Record<string, string | number>) => translate(locale, key as never, vars)) as Translate;

const note = (id: string, readAt: string | null = null): Notification => ({
  id, kind: 'period_close_reminder', title: `T${id}`, body: 'b', data: {}, legalEntityId: null,
  readAt, createdAt: '2026-12-08T09:00:00.000Z', updatedAt: '2026-12-08T09:00:00.000Z',
});
const list: NotificationList = { notifications: [note('1'), note('2', '2026-12-07T10:00:00.000Z'), note('3')], unreadCount: 2 };
const now = new Date('2026-12-08T12:00:00.000Z');

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('API calls', () => {
  it('lists unread or all notifications with the bearer token', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, list));
    expect(await fetchNotifications('tok', 'unread', fetcher)).toEqual(list);
    await fetchNotifications('tok', 'all', fetcher);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(['/api/v1/notifications?unread=true&limit=200', '/api/v1/notifications?limit=200']);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer tok' }, cache: 'no-store' });
  });

  it('reads the unread count', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(200, { notifications: [], unreadCount: 4 }));
    expect(await fetchUnreadCount('tok', fetcher)).toBe(4);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/notifications?unread=true&limit=1');
  });

  it('marks one or all as read', async () => {
    const one = vi.fn().mockResolvedValue(reply(204));
    await markRead('tok', 'abc', one);
    expect(one.mock.calls[0]![0]).toBe('/api/v1/notifications/abc/read');
    expect(one.mock.calls[0]![1]).toMatchObject({ method: 'POST' });
    const all = vi.fn().mockResolvedValue(reply(200, { updated: 3 }));
    expect(await markAllRead('tok', all)).toBe(3);
    expect(all.mock.calls[0]![0]).toBe('/api/v1/notifications/read-all');
  });

  it("throws the API's error message, or a fallback", async () => {
    await expect(markRead('tok', 'x', vi.fn().mockResolvedValue(reply(404, { error: 'Notification not found' })))).rejects.toThrow('Notification not found');
    await expect(fetchNotifications('tok', 'all', vi.fn().mockResolvedValue(new Response('oops', { status: 502 })))).rejects.toThrow('Unable to load notifications');
  });
});

describe('afterRead', () => {
  it('drops the notification from the unread view', () => {
    const next = afterRead(list, '1', 'unread', now);
    expect(next.notifications.map((n) => n.id)).toEqual(['2', '3']);
    expect(next.unreadCount).toBe(1);
  });

  it('stamps it in the full view', () => {
    const next = afterRead(list, '3', 'all', now);
    expect(next.notifications.map((n) => n.readAt)).toEqual([null, '2026-12-07T10:00:00.000Z', now.toISOString()]);
    expect(next.unreadCount).toBe(1);
  });

  it('changes nothing for one already read or unknown', () => {
    expect(afterRead(list, '2', 'all', now)).toBe(list);
    expect(afterRead(list, 'nope', 'all', now)).toBe(list);
  });
});

describe('afterReadAll', () => {
  it('empties the unread view and stamps the full view', () => {
    expect(afterReadAll(list, 'unread', now)).toEqual({ notifications: [], unreadCount: 0 });
    const all = afterReadAll(list, 'all', now);
    expect(all.unreadCount).toBe(0);
    expect(all.notifications.map((n) => n.readAt)).toEqual([now.toISOString(), '2026-12-07T10:00:00.000Z', now.toISOString()]);
  });
});

describe('timeAgo', () => {
  it.each([
    ['2026-12-08T11:59:30.000Z', 'just now'],
    ['2026-12-08T11:59:00.000Z', '1 minute ago'],
    ['2026-12-08T11:15:00.000Z', '45 minutes ago'],
    ['2026-12-08T09:00:00.000Z', '3 hours ago'],
    ['2026-12-07T12:00:00.000Z', '1 day ago'],
    ['2026-12-02T12:00:00.000Z', '6 days ago'],
    ['2026-11-30T12:00:00.000Z', '2026-11-30'],
    ['2026-12-08T13:00:00.000Z', 'just now'],
  ])('%s -> %s', (iso, expected) => {
    expect(timeAgo(iso, now)).toBe(expected);
  });
});

describe('kindLabel', () => {
  it('names known kinds and tidies unknown ones', () => {
    expect(kindLabel('period_close_reminder')).toBe('Period close');
    expect(kindLabel('invoice_overdue')).toBe('Invoice overdue');
  });
});

describe('notifications in the reader\'s language', () => {
  const n = (kind: string, data: Record<string, unknown>) => ({ kind, data, title: 'Stored title', body: 'Stored body' });
  it('words a period close reminder from its facts, and keeps the stored text without them', () => {
    const close = n('period_close_reminder', {
      periodId: 'p', periodName: 'November 2026', entityName: 'Cedar Trading', endDate: '2026-11-30', state: 'OPEN', daysOverdue: 3,
      pendingJournals: { draft: 2, submitted: 0, approved: 1 }, checklistRemaining: 4,
    });
    expect(notificationText(close, tr('en'))).toEqual({
      title: 'Close November 2026 for Cedar Trading',
      body: 'November 2026 ended on 2026-11-30 (3 days ago) and is still open. Journals not yet posted, drafts: 2, approved but not posted: 1. Close checklist steps remaining: 4.',
    });
    const ar = notificationText(close, tr('ar'));
    expect(ar.title).toContain('أقفل');
    expect(ar.body).toContain('مسودات');
    expect(ar.body).toContain('مفتوحة');
    expect(notificationText({ ...close, data: { ...close.data, entityName: undefined } }, tr('ar'))).toEqual({ title: 'Stored title', body: 'Stored body' });
    expect(notificationText({ ...close, data: { ...close.data, periodName: 'Period 11', periodNumber: 11, periodNamed: false } }, tr('ar')).title).toBe('أقفل الفترة 11 لـ Cedar Trading');
    expect(notificationText(n('something_new', {}), tr('ar')).title).toBe('Stored title');
  });
  it('words reopen requests and decisions with capacity and state labels', () => {
    const asked = n('period_reopen_request', {
      periodId: 'p', periodName: 'November', fiscalYear: 2026, requestedBy: 'dir@x.test', fromState: 'CLOSED', toState: 'OPEN', reason: 'Late invoice.', outstanding: ['FINANCE_DIRECTOR', 'CONTROLLER'],
    });
    expect(notificationText(asked, tr('en')).body).toBe('dir@x.test asks to move November 2026 from closed to open: Late invoice. Still needed: Finance director, Controller.');
    expect(notificationText(asked, tr('ar')).body).toContain('المدير المالي');
    const decided = n('period_reopen_decision', { periodId: 'p', periodName: 'November', fiscalYear: 2026, status: 'REJECTED', toState: 'OPEN', resolvedBy: 'cfo@x.test', note: 'No evidence' });
    expect(notificationText(decided, tr('en'))).toEqual({ title: 'Reopening November 2026: rejected', body: 'Your request to reopen November 2026 was rejected by cfo@x.test: No evidence' });
  });
  it('words an accrual whose reversal waits, and leads to the journal', () => {
    const waiting = n('journal_auto_reversal_waiting', { journalId: '11111111-1111-4111-a111-111111111111', number: 'JE-000042', date: '2027-01-01', error: 'x',
      errorCode: 'auto_reversal_period_not_open', errorDetails: { date: '2027-01-01', state: 'FUTURE' } });
    expect(notificationText(waiting, tr('en'))).toEqual({
      title: 'Journal JE-000042 is not reversed yet',
      body: 'Its reversal on 2027-01-01 could not be posted: The period of 2027-01-01, the day the journal is to be reversed, is not open (state: Future).',
    });
    expect(notificationText(waiting, tr('ar')).title).toContain('JE-000042');
    expect(notificationLink(waiting)).toMatchObject({ href: '/journals?id=11111111-1111-4111-a111-111111111111', key: 'notif.link.journal' });
    expect(notificationText(n('journal_auto_reversal_waiting', {}), tr('en')).body).toBe('Stored body');
  });
  it('words an expense claim sent back, and leads to the claim', () => {
    const back = n('expense_claim_sent_back', { claimId: '11111111-1111-4111-a111-111111111111', number: 'EC-000001', employee: 'Rana Haddad', reason: 'Attach the receipt' });
    expect(notificationText(back, tr('en'))).toEqual({ title: 'Expense claim EC-000001 was sent back', body: 'Rana Haddad’s claim: Attach the receipt' });
    expect(notificationText(back, tr('ar')).title).toContain('EC-000001');
    expect(notificationLink(back)).toMatchObject({ href: '/ap/expense-claims?id=11111111-1111-4111-a111-111111111111', key: 'notif.link.expenseClaim' });
    expect(notificationText(n('expense_claim_sent_back', {}), tr('en')).body).toBe('Stored body');
  });

  it('words a paused recurring template with its refusal in the reader\'s language', () => {
    const paused = n('recurring_invoice_paused', { recurringInvoiceId: 'r', kind: 'ap', code: 'RENT', date: '2027-01-31', error: 'No period', errorCode: 'period_missing' });
    expect(notificationText(paused, tr('en')).title).toBe('Recurring supplier invoice RENT is paused');
    const ar = notificationText(paused, tr('ar'));
    expect(ar.title).toContain('RENT');
    expect(ar.body).not.toContain('No period');
    // The refusal, an Arabic sentence with a date inside, is not wrapped as a left-to-right token (only its date is).
    const dated = notificationText(n('recurring_journal_paused', { code: 'R', date: '2027-01-31', error: 'x', errorCode: 'period_missing_on', errorDetails: { day: '2027-01-31' } }), tr('ar'), 'ar').body;
    expect(dated).toContain('\u2066' + '2027-01-31' + '\u2069');
    expect(dated).not.toMatch(/\u2066[\u0600-\u06FF]/);
    // Written before the facts were kept: the code there was the refusal's, and there is no message.
    expect(notificationText(n('recurring_journal_paused', { recurringJournalId: 'r', code: 'period_missing', date: '2027-01-31' }), tr('ar')).body).toBe('Stored body');
  });
  it('names kinds, links and times in Arabic', () => {
    expect(kindLabel('period_close_reminder', tr('ar'))).toBe('إقفال الفترة');
    expect(kindLabel('invoice_overdue', tr('ar'))).toBe('Invoice overdue');
    expect(notificationLink({ kind: 'period_reopen_request', data: { periodId: '11111111-1111-4111-a111-111111111111' } })?.key).toBe('notif.link.review');
    expect(timeAgo('2026-12-08T09:00:00.000Z', now, 'ar')).toBe('منذ 3 ساعات');
    expect(timeAgo('2026-12-08T11:59:30.000Z', now, 'ar')).toBe('الآن');
    expect(timeAgo('2026-12-08T10:00:00.000Z', now, 'ar')).toBe('منذ ساعتين');
    expect(notificationText(n('period_close_reminder', { periodName: 'P', entityName: 'E', endDate: '2026-11-30', state: 'OPEN', daysOverdue: 22, pendingJournals: {} }), tr('ar'), 'ar').body).toContain('منذ 22 يوماً');
    // A refusal whose words need a detail the notice did not carry keeps the server's message.
    expect(notificationText(n('recurring_journal_paused', { code: 'R', date: '2027-01-31', error: 'No fiscal period covers 2027-01-31', errorCode: 'period_missing_on' }), tr('ar'), 'ar').body).toContain('No fiscal period covers');
  });
});
